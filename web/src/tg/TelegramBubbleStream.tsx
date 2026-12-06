import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Image as ImageIcon,
  KeyRound,
  Languages,
  LayoutList,
  Link2,
  Loader2,
  Mail,
  MailOpen,
  Maximize2,
  MessageSquare,
  MoreHorizontal,
  PanelRight,
  Paperclip,
  RefreshCw,
  Reply,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Trash2,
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
  type TGPrefAction,
} from '../api/client';
import type { ActiveChatTarget } from './TelegramChatList';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import {
  useMailDisplayPrefs,
  type DefaultMailBodyMode,
} from '../mailPrefs';
import type { ResolvedTheme } from '../theme';
import { NativeRichMailBody } from './NativeRichMailBody';
import {
  estimateBubbleVisualLength,
  extractDistinctToAddress,
  formatTGBubbleTime,
  formatTGBytes,
  formatTGDatePill,
  getAttachmentKindBadge,
  getAvatarGradient,
  getAvatarInitials,
  getDayKey,
  inferLocalSenderCategory,
  isSafeHttpUrl,
  normalizeBubbleText,
  normalizeSubjectTopic,
  renderLinkedText,
} from './tgUtils';

export interface UnreadBannerSnapshot {
  chatKey: string;
  firstUnreadId: number;
  count: number;
}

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
  onSentMessage: (sent: MessageSummary) => void;
  onSyncAccount: (id: number) => void;
  onEditAccount: (acc: Account) => void;
  onUpdateCachedTranslation: (
    msgId: number,
    subject: string,
    body: string,
    hasHTML: boolean,
    translatedHTML?: string
  ) => void;
}

const COLLAPSE_CHAR_LIMIT = 900;
const COLLAPSE_CHAR_TRIGGER = 1150;
const COLLAPSE_LINE_LIMIT = 18;
const COLLAPSE_LINE_TRIGGER = 24;
const BUBBLE_RICH_COLLAPSE_MAX_PX = 480;
const BUBBLE_RICH_COLLAPSE_TRIGGER_PX = 620;
const CARD_RICH_COLLAPSE_MAX_PX = 580;
const CARD_RICH_COLLAPSE_TRIGGER_PX = 740;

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
  unreadBanner,
  chatDisplayMode,
  onChangeChatDisplayMode,
  inspectorOpen,
  onToggleInspector,
  resolvedTheme,
  chatSearch,
  onChatSearchChange,
  onBackMobile,
  onLoadOlder,
  onOpenHTMLModal,
  onOpenComposeWithDraft,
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
  const {
    defaultBodyMode,
    allowRemoteImages,
    setDefaultBodyMode,
    setAllowRemoteImages,
  } = useMailDisplayPrefs();
  const orderedMessages = useMemo(
    () => [...messagesDesc].reverse(),
    [messagesDesc]
  );

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef<boolean>(true);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const prevChatKeyRef = useRef<string>('');
  const prevLatestIdRef = useRef<number>(0);
  const prependAnchorRef = useRef<{
    prevScrollHeight: number;
    prevScrollTop: number;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const edgeSwipeRef = useRef<{ x: number; y: number } | null>(null);

  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [newBelowCount, setNewBelowCount] = useState(0);
  const [searchBarOpen, setSearchBarOpen] = useState(false);
  const [mobileMenuMsgId, setMobileMenuMsgId] = useState<number | null>(null);
  const [richModeOverrideIds, setRichModeOverrideIds] = useState<
    Record<number, DefaultMailBodyMode>
  >({});

  const [copiedId, setCopiedId] = useState<string | number | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const [fullTextById, setFullTextById] = useState<Record<number, string>>({});
  const [fullHTMLById, setFullHTMLById] = useState<Record<number, string>>({});
  const [fullTransHTMLById, setFullTransHTMLById] = useState<
    Record<number, string>
  >({});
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

  // 底部圆角船坞式 SMTP 回复框状态
  const [replyFromAccountId, setReplyFromAccountId] = useState<number>(0);
  const [replyToEmail, setReplyToEmail] = useState<string>('');
  const [quotedMsg, setQuotedMsg] = useState<ChatBubbleMessage | null>(null);
  const [replySubject, setReplySubject] = useState<string>('');
  const [showSubjectInput, setShowSubjectInput] = useState(false);
  const [showRecipientEdit, setShowRecipientEdit] = useState(false);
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
    setMobileMenuMsgId(null);
    setQuotedMsg(null);
    setReplyText('');
    setReplyFiles([]);
    setReplySubject('');
    setShowSubjectInput(false);
    setShowRecipientEdit(false);
    setSendErr('');
    setFullHTMLById({});
    setFullTextById({});
    setFullTransHTMLById({});
    setExpandedIds({});
  }, [chatIdentity]);

  // 自动匹配最合理的发件邮箱账号与回复目标地址
  useEffect(() => {
    if (IS_LITE_EDITION || !activeChat) return;
    if (activeChat.kind === 'channel') {
      setReplyFromAccountId(activeChat.accountId);
      const targetMsg =
        quotedMsg ||
        [...orderedMessages]
          .reverse()
          .find((m) => m.direction !== 'outbound' && m.from_address);
      setReplyToEmail(targetMsg?.from_address || '');
    } else if (activeChat.kind === 'sender') {
      const targetAddr =
        quotedMsg?.from_address ||
        activeChat.senderAddress ||
        (activeChat.senderKey.includes('@') ? activeChat.senderKey : '');
      setReplyToEmail(targetAddr);

      const refMsg = quotedMsg || orderedMessages[orderedMessages.length - 1];
      const preferredId =
        refMsg?.account_id ||
        currentSenderThread?.last_account_id ||
        accounts.find((a) => a.enabled)?.id ||
        accounts[0]?.id ||
        0;
      setReplyFromAccountId(preferredId);
    }
  }, [activeChat, orderedMessages, currentSenderThread, accounts, quotedMsg]);

  // 自适应调整回复框高度（1 ~ 5 行）
  useEffect(() => {
    const el = replyInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(116, Math.max(36, el.scrollHeight))}px`;
  }, [replyText]);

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
    if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distFromBottom < 120;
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

  const defaultReplyTarget = useMemo(() => {
    if (quotedMsg) return quotedMsg;
    for (let i = orderedMessages.length - 1; i >= 0; i--) {
      if (orderedMessages[i].direction !== 'outbound') {
        return orderedMessages[i];
      }
    }
    return orderedMessages[orderedMessages.length - 1] || null;
  }, [quotedMsg, orderedMessages]);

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

  const handleQuoteReply = (msg: ChatBubbleMessage) => {
    if (IS_LITE_EDITION) return;
    setQuotedMsg(msg);
    if (msg.from_address && msg.direction !== 'outbound') {
      setReplyToEmail(msg.from_address);
    }
    if (msg.account_id) {
      setReplyFromAccountId(msg.account_id);
    }
    setTimeout(() => {
      replyInputRef.current?.focus();
    }, 20);
  };

  const handleToggleBubbleTranslate = async (msg: ChatBubbleMessage) => {
    if (IS_LITE_EDITION) return;
    const currentlyShown = Boolean(translatedOpenIds[msg.id]);
    if (currentlyShown) {
      setTranslatedOpenIds((prev) => ({ ...prev, [msg.id]: false }));
      return;
    }

    const effectiveMode: DefaultMailBodyMode =
      richModeOverrideIds[msg.id] || defaultBodyMode;
    const wantsRichHTML = msg.has_html && effectiveMode !== 'plain';

    // 若富文本译文超 512KB 在列表中被省略，按需单封补拉全文
    if (
      wantsRichHTML &&
      msg.has_translated_html &&
      !msg.translated_html &&
      fullTransHTMLById[msg.id] === undefined
    ) {
      await ensureFullMessageBodies(msg);
    }

    const hasReadyTranslation = Boolean(
      (msg.translated_body || msg.translated_subject) &&
        (!wantsRichHTML || msg.has_translated_html)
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
        setFullTransHTMLById((prev) => ({
          ...prev,
          [msg.id]: res.translated_html!,
        }));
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

  const ensureFullMessageBodies = async (msg: ChatBubbleMessage) => {
    if (loadingFullTextIds[msg.id]) return;
    const needText = msg.text_truncated && fullTextById[msg.id] === undefined;
    const needHTML = msg.html_truncated && fullHTMLById[msg.id] === undefined;
    const needTransHTML =
      msg.has_translated_html &&
      !msg.translated_html &&
      fullTransHTMLById[msg.id] === undefined;
    if (!needText && !needHTML && !needTransHTML) return;

    setLoadingFullTextIds((prev) => ({
      ...prev,
      [msg.id]: true,
    }));
    try {
      const detail = await api.getMessage(msg.id, false);
      if (detail.text_body) {
        setFullTextById((prev) => ({
          ...prev,
          [msg.id]: detail.text_body,
        }));
      }
      if (detail.html_body) {
        setFullHTMLById((prev) => ({
          ...prev,
          [msg.id]: detail.html_body,
        }));
      }
      if (detail.translated_html) {
        setFullTransHTMLById((prev) => ({
          ...prev,
          [msg.id]: detail.translated_html!,
        }));
      }
    } catch {
      // 保持已有内容展示
    } finally {
      setLoadingFullTextIds((prev) => ({
        ...prev,
        [msg.id]: false,
      }));
    }
  };

  const handleExpandText = async (
    msg: ChatBubbleMessage,
    currentlyExpanded: boolean
  ) => {
    const nextExpanded = !currentlyExpanded;
    setExpandedIds((prev) => ({
      ...prev,
      [msg.id]: nextExpanded,
    }));
    if (nextExpanded) {
      await ensureFullMessageBodies(msg);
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
      setShowRecipientEdit(true);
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
      const targetMsg = defaultReplyTarget;

      const sent = await api.sendTGMail({
        account_id: replyFromAccountId,
        to: replyToEmail.trim(),
        subject: replySubject.trim(),
        text_body: replyText,
        reply_to_msg_id:
          targetMsg && targetMsg.direction !== 'outbound' ? targetMsg.id : 0,
        attachments: atts,
      });

      setReplyText('');
      setReplyFiles([]);
      setQuotedMsg(null);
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
      <main className="flex-1 h-full tg-chat-wallpaper flex flex-col items-center justify-center p-6 select-none gap-2.5">
        <div className="px-5 py-3 rounded-2xl bg-black/25 dark:bg-[#17212b]/88 backdrop-blur-md text-white text-xs sm:text-sm font-medium shadow-sm flex items-center gap-2">
          <MessageSquare className="w-4 h-4 opacity-85" />
          <span>
            {tr(
              '在左侧选择一个联系人对话或邮箱频道开始看信',
              'Select a conversation or mailbox channel on the left to start reading'
            )}
          </span>
        </div>
        <div className="text-[11px] text-slate-700/80 dark:text-[#8fa2b7]/85 font-medium">
          {tr(
            '⌘K 聚光灯全文搜索 · Alt+↑/↓ 切换对话 · Alt+I 联系人透视侧栏',
            '⌘K Spotlight Search · Alt+↑/↓ Switch Chat · Alt+I Contact Inspector'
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
  let isFeedSender = false;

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
        ? tr('IDLE 实时监听', 'IDLE live')
        : channelAccount?.status === 'syncing'
        ? tr('正在同步...', 'Syncing...')
        : channelAccount?.status === 'error'
        ? tr(
            `异常: ${channelAccount.last_error}`,
            `Error: ${channelAccount.last_error}`
          )
        : tr('就绪', 'Ready');
    headerSubtitle = tr(
      `${channelAccount?.email || ''} · ${statusLabel} · 共 ${total} 封`,
      `${channelAccount?.email || ''} · ${statusLabel} · ${total} ${
        total === 1 ? 'email' : 'emails'
      }`
    );
    avatarSeed = channelAccount?.email || String(activeChat.accountId);
  } else {
    headerTitle = activeChat.senderName || activeChat.senderAddress;
    const cat =
      currentSenderThread?.category ||
      inferLocalSenderCategory(
        activeChat.senderAddress,
        activeChat.senderKey,
        currentSenderThread?.category_override,
        currentSenderThread?.otp_count || 0,
        Boolean(currentSenderThread?.last_verify_url),
        currentSenderThread?.outbound_count || 0
      );
    isFeedSender = cat === 'feeds';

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
      ? tr(`共 ${total} 封`, `${total} ${total === 1 ? 'email' : 'emails'}`)
      : tr(
          `共 ${total} 封往来`,
          `${total} ${total === 1 ? 'message' : 'messages'}`
        );
    headerSubtitle = activeChat.senderAddress
      ? `${activeChat.senderAddress} · ${crossHint}${totalSummary}`
      : `${crossHint}${totalSummary}`;
    avatarSeed = activeChat.senderKey;
  }

  const grad = getAvatarGradient(avatarSeed);
  const initials = getAvatarInitials(headerTitle, avatarSeed);
  const activeUnreadBanner =
    unreadBanner && unreadBanner.chatKey === chatIdentity ? unreadBanner : null;

  return (
    <main
      onTouchStart={(e) => {
        const t = e.touches[0];
        if (t.clientX <= 32) {
          edgeSwipeRef.current = { x: t.clientX, y: t.clientY };
        } else {
          edgeSwipeRef.current = null;
        }
      }}
      onTouchEnd={(e) => {
        const start = edgeSwipeRef.current;
        edgeSwipeRef.current = null;
        if (!start) return;
        const end = e.changedTouches[0];
        if (end.clientX - start.x > 68 && Math.abs(end.clientY - start.y) < 42) {
          onBackMobile();
        }
      }}
      className="flex-1 min-w-0 h-full flex flex-col relative tg-chat-wallpaper safe-area-top"
    >
      {/* Telegram 聊天室顶栏 */}
      <header className="h-13 px-3 sm:px-4 bg-white/95 dark:bg-[#17212b]/95 backdrop-blur-md border-b border-slate-200/80 dark:border-[#0e1621] flex items-center justify-between gap-2 shrink-0 z-10">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            title={tr('返回会话列表', 'Back to chats')}
            className="md:hidden p-1.5 -ml-1 rounded-full text-slate-600 dark:text-[#8fa2b7] hover:bg-slate-100 dark:hover:bg-[#232e3c] cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          {/* 点击顶栏身份块即可打开/收起右侧联系人透视抽屉 */}
          <button
            type="button"
            onClick={onToggleInspector}
            title={tr(
              '点击查看会话详情、历史验证码与往来附件 (Alt+I)',
              'Toggle contact inspector, OTPs & files (Alt+I)'
            )}
            className="flex items-center gap-2.5 py-1 px-1.5 -ml-1 rounded-xl hover:bg-slate-100/90 dark:hover:bg-[#232e3c] transition-colors cursor-pointer min-w-0 text-left"
          >
            {isOTPBot ? (
              <div className="w-9 h-9 rounded-2xl bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white shadow-2xs shrink-0">
                <KeyRound className="w-4 h-4" />
              </div>
            ) : (
              <div
                className={`w-9 h-9 ${
                  isFeedSender ? 'rounded-2xl' : 'rounded-full'
                } bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-xs shadow-2xs shrink-0`}
              >
                {initials}
              </div>
            )}

            <div className="min-w-0">
              <div
                data-allhub-header-email={channelAccount?.email || undefined}
                className="flex items-center gap-1.5 min-w-0"
              >
                <span className="text-sm font-semibold text-slate-900 dark:text-white truncate leading-tight">
                  {headerTitle}
                </span>
                {currentSenderThread?.is_muted && (
                  <BellOff className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                )}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-[#7f91a4] truncate mt-0.5 tabular-nums">
                {headerSubtitle}
              </div>
            </div>
          </button>

          {activeChat.kind === 'sender' &&
            accountScopeId > 0 &&
            onChangeAccountScope && (
              <button
                type="button"
                onClick={() => onChangeAccountScope(0)}
                title={tr(
                  '取消单邮箱过滤，显示全部收件箱消息',
                  'Clear mailbox filter'
                )}
                className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#3390ec]/12 hover:bg-[#3390ec]/20 text-[#2481cc] dark:bg-[#3390ec]/25 dark:text-[#7cc4ff] text-[10px] font-medium shrink-0 cursor-pointer"
              >
                <Filter className="w-2.5 h-2.5" />
                <span className="max-w-[96px] truncate">
                  {accounts.find((a) => a.id === accountScopeId)
                    ?.display_name ||
                    accounts
                      .find((a) => a.id === accountScopeId)
                      ?.email.split('@')[0] ||
                    tr('已过滤', 'Filtered')}
                </span>
                <X className="w-2.5 h-2.5" />
              </button>
            )}
        </div>

        {/* 顶栏右侧动作组：最新验证码胶囊 + 气泡/卡片双态切换 + 搜索/已读/透视栏 */}
        <div className="flex items-center gap-1 shrink-0">
          {latestOTPMessage && (
            <button
              type="button"
              onClick={() =>
                handleCopyTextWithKey(latestOTPMessage.otp_code, 'header')
              }
              title={tr(
                '一键复制本会话最新验证码',
                'Copy latest OTP in this chat'
              )}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] sm:text-xs font-mono font-semibold transition-colors cursor-pointer tabular-nums ${
                copiedId === 'header'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:bg-emerald-500/20 dark:text-emerald-300'
              }`}
            >
              {copiedId === 'header' ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>{latestOTPMessage.otp_code}</span>
                </>
              ) : (
                <>
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>{latestOTPMessage.otp_code}</span>
                </>
              )}
            </button>
          )}

          {/* 聊天气泡 ⇄ 邮件卡片 双模式切换器（借鉴 ChatInbox 消息/会话切换） */}
          <div className="inline-flex p-0.5 rounded-full bg-slate-100 dark:bg-[#0e1621] text-[11px]">
            <button
              type="button"
              onClick={() => onChangeChatDisplayMode('bubble')}
              title={tr('轻快聊天气泡视图', 'Compact chat bubbles view')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                chatDisplayMode === 'bubble'
                  ? 'bg-white dark:bg-[#2b5278] text-[#2481cc] dark:text-white shadow-2xs'
                  : 'text-slate-500 dark:text-[#7f91a4] hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <MessageSquare className="w-3 h-3" />
              <span className="hidden sm:inline">{tr('气泡', 'Chat')}</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeChatDisplayMode('card')}
              title={tr('舒展完整邮件卡片视图', 'Full email cards view')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                chatDisplayMode === 'card'
                  ? 'bg-white dark:bg-[#2b5278] text-[#2481cc] dark:text-white shadow-2xs'
                  : 'text-slate-500 dark:text-[#7f91a4] hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <LayoutList className="w-3 h-3" />
              <span className="hidden sm:inline">{tr('卡片', 'Cards')}</span>
            </button>
          </div>

          {/* 默认正文打开模式：原信排版 ⇄ 富文本 ⇄ 纯文本 */}
          <div className="hidden sm:inline-flex p-0.5 rounded-full bg-slate-100 dark:bg-[#0e1621] text-[11px]">
            {(
              [
                {
                  key: 'original',
                  label: tr('原信排版', 'Orig'),
                  title: tr(
                    '默认打开原信排版（独立原色信纸展示）',
                    'Default: Original paper layout'
                  ),
                  icon: <MailOpen className="w-3 h-3" />,
                },
                {
                  key: 'rich',
                  label: tr('富文本', 'Rich'),
                  title: tr(
                    '默认打开富文本（自适应气泡与深浅色主题）',
                    'Default: Theme-adaptive rich HTML'
                  ),
                  icon: <Code2 className="w-3 h-3" />,
                },
                {
                  key: 'plain',
                  label: tr('纯文本', 'Plain'),
                  title: tr(
                    '默认打开纯文本（仅显示纯文字与超链接）',
                    'Default: Plain text'
                  ),
                  icon: <FileText className="w-3 h-3" />,
                },
              ] as const
            ).map((opt) => {
              const active = defaultBodyMode === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => {
                    setRichModeOverrideIds({});
                    setDefaultBodyMode(opt.key);
                  }}
                  title={opt.title}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-[#2b5278] text-[#2481cc] dark:text-white shadow-2xs'
                      : 'text-slate-500 dark:text-[#7f91a4] hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {opt.icon}
                  <span className="hidden xl:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>

          {/* 默认展示外链图片 ⇄ 默认屏蔽外链图片 全局开关 */}
          <button
            type="button"
            onClick={() => setAllowRemoteImages(!allowRemoteImages)}
            title={
              allowRemoteImages
                ? tr(
                    '当前默认展示外链图片（点击切换为默认屏蔽图片）',
                    'Default: Show remote images (click to block images by default)'
                  )
                : tr(
                    '当前默认屏蔽外链图片（点击切换为默认展示图片）',
                    'Default: Block remote images (click to show images by default)'
                  )
            }
            className={`hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
              allowRemoteImages
                ? 'bg-slate-100 text-slate-600 hover:text-slate-900 dark:bg-[#0e1621] dark:text-[#9ab1c7] dark:hover:text-white'
                : 'bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:bg-amber-500/20 dark:text-amber-300'
            }`}
          >
            {allowRemoteImages ? (
              <ImageIcon className="w-3.5 h-3.5 text-[#3390ec] dark:text-[#6ab2f2]" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
            )}
            <span className="hidden 2xl:inline">
              {allowRemoteImages
                ? tr('展示图片', 'Img On')
                : tr('屏蔽图片', 'Img Off')}
            </span>
          </button>

          <button
            type="button"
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
            type="button"
            onClick={onMarkChatAllRead}
            title={tr('将本对话全部邮件标为已读', 'Mark all as read')}
            className="hidden sm:inline-flex p-2 rounded-full text-slate-500 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
          >
            <CheckCheck className="w-4 h-4" />
          </button>

          {channelAccount && (
            <>
              <button
                type="button"
                onClick={() => onSyncAccount(channelAccount!.id)}
                title={tr(
                  '立即同步此邮箱频道',
                  'Sync this mailbox channel now'
                )}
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
                type="button"
                onClick={() => onEditAccount(channelAccount!)}
                title={tr('修改该邮箱频道连接配置', 'Configure mailbox')}
                className="hidden sm:inline-flex p-2 rounded-full text-slate-500 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-4 h-4" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onToggleInspector}
            title={tr(
              '展开/收起联系人信息与附件侧栏 (Alt+I)',
              'Toggle contact & attachments inspector (Alt+I)'
            )}
            aria-label={tr('切换联系人信息侧栏', 'Toggle contact inspector')}
            className={`p-2 rounded-full transition-colors cursor-pointer ${
              inspectorOpen
                ? 'bg-[#3390ec]/15 text-[#2481cc] dark:text-[#6ab2f2]'
                : 'text-slate-500 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:bg-[#232e3c]'
            }`}
          >
            <PanelRight className="w-4 h-4" />
          </button>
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
              '在当前对话内过滤关键字或验证码...',
              'Filter keywords or OTPs in this chat...'
            )}
            autoFocus
            className="flex-1 text-xs bg-transparent text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-[#6c7883] outline-none"
          />
          {chatSearch && (
            <button
              type="button"
              onClick={() => onChatSearchChange('')}
              className="text-xs text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
            >
              {tr('清空', 'Clear')}
            </button>
          )}
          <button
            type="button"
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
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-black/25 hover:bg-black/35 dark:bg-[#182533]/90 dark:hover:bg-[#203142] backdrop-blur-md text-white text-xs font-medium shadow-xs transition-colors cursor-pointer tabular-nums"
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
                  className={`h-20 rounded-2xl bg-white/75 dark:bg-[#182533]/80 animate-pulse ${
                    k === 2 ? 'ml-auto w-3/4' : 'w-4/5'
                  }`}
                />
              ))}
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
              const showUnreadDivider =
                activeUnreadBanner &&
                activeUnreadBanner.firstUnreadId === msg.id;

              const isOutbound = msg.direction === 'outbound';
              const showSenderHeader =
                !isOutbound &&
                (activeChat.kind === 'channel' ||
                  activeChat.kind === 'otp_bot');

              const isTranslatedOpen = Boolean(translatedOpenIds[msg.id]);
              const isTranslating = Boolean(translatingIds[msg.id]);
              const transErr = translateErrById[msg.id];

              // 智能判断连续消息是否属于同一邮件话题（折叠重复 Re: 主题头）
              const curTopic = normalizeSubjectTopic(msg.subject);
              const prevTopic = prevMsg
                ? normalizeSubjectTopic(prevMsg.subject)
                : '';
              const isRepeatedSubject =
                chatDisplayMode === 'bubble' &&
                activeChat.kind === 'sender' &&
                Boolean(curTopic) &&
                curTopic === prevTopic &&
                !isTranslatedOpen;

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
              const effectiveBodyMode: DefaultMailBodyMode =
                richModeOverrideIds[msg.id] || defaultBodyMode;
              const isOriginalMode = effectiveBodyMode === 'original';

              const resolvedRichHTML =
                fullHTMLById[msg.id] !== undefined
                  ? fullHTMLById[msg.id]
                  : msg.html_body || '';
              const resolvedTransHTML =
                fullTransHTMLById[msg.id] !== undefined
                  ? fullTransHTMLById[msg.id]
                  : msg.translated_html || '';
              const activeRichHTML = isTranslatedOpen
                ? resolvedTransHTML ||
                  (!msg.translated_body ? resolvedRichHTML : '')
                : resolvedRichHTML;

              const showNativeRich =
                msg.has_html &&
                effectiveBodyMode !== 'plain' &&
                Boolean(activeRichHTML);

              const visualCharLen = estimateBubbleVisualLength(rawBody);
              const isLongText =
                visualCharLen > COLLAPSE_CHAR_TRIGGER ||
                lineCount > COLLAPSE_LINE_TRIGGER ||
                msg.text_truncated ||
                (msg.html_truncated &&
                  effectiveBodyMode !== 'plain' &&
                  !activeRichHTML);
              const expanded = Boolean(expandedIds[msg.id]);
              const displayedText =
                isLongText && !expanded
                  ? rawBody
                      .split('\n')
                      .slice(0, COLLAPSE_LINE_LIMIT)
                      .join('\n')
                      .slice(0, COLLAPSE_CHAR_LIMIT)
                      .trimEnd()
                  : rawBody;

              const isCopiedOTP = copiedId === msg.id;
              const isCopiedVerify = copiedId === `verify:${msg.id}`;
              const hasRichExtras = Boolean(
                msg.otp_code || msg.verify_url || msg.attachments.length > 0
              );
              const showMobileActions = mobileMenuMsgId === msg.id;

              // 悬浮/内联共享单封邮件操作组
              const actionButtons = (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-0.5 p-0.5 rounded-full bg-white/96 dark:bg-[#1f2c3a]/96 backdrop-blur-md shadow-md border border-slate-200/80 dark:border-[#2e3f52]"
                >
                  {!IS_LITE_EDITION && !isOutbound && (
                    <button
                      type="button"
                      onClick={() => {
                        handleQuoteReply(msg);
                        setMobileMenuMsgId(null);
                      }}
                      title={tr('引用回复此邮件', 'Reply to this email')}
                      className="p-1.5 rounded-full text-slate-500 hover:text-[#2481cc] hover:bg-slate-100 dark:text-[#9ab1c7] dark:hover:text-white dark:hover:bg-[#2b3c4e] transition-colors cursor-pointer"
                    >
                      <Reply className="w-3.5 h-3.5" />
                    </button>
                  )}

                  {!IS_LITE_EDITION && !isOutbound && (
                    <button
                      type="button"
                      disabled={isTranslating}
                      onClick={() => handleToggleBubbleTranslate(msg)}
                      title={
                        isTranslatedOpen
                          ? tr('切回原文', 'Show original')
                          : tr('原位译为中文', 'Translate inline')
                      }
                      className={`p-1.5 rounded-full transition-colors cursor-pointer ${
                        isTranslatedOpen
                          ? 'bg-[#3390ec] text-white'
                          : 'text-slate-500 hover:text-[#2481cc] hover:bg-slate-100 dark:text-[#9ab1c7] dark:hover:text-white dark:hover:bg-[#2b3c4e]'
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
                    onClick={() => {
                      onOpenHTMLModal(msg);
                      setMobileMenuMsgId(null);
                    }}
                    title={
                      msg.has_html
                        ? tr('打开原信富文本排版', 'Open original HTML view')
                        : tr('查看邮件详情', 'View email details')
                    }
                    className="p-1.5 rounded-full text-slate-500 hover:text-[#2481cc] hover:bg-slate-100 dark:text-[#9ab1c7] dark:hover:text-white dark:hover:bg-[#2b3c4e] transition-colors cursor-pointer"
                  >
                    {msg.has_html ? (
                      <ExternalLink className="w-3.5 h-3.5" />
                    ) : (
                      <FileText className="w-3.5 h-3.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleStar(msg)}
                    title={
                      msg.is_starred
                        ? tr('取消星标', 'Unstar')
                        : tr('加星标', 'Star')
                    }
                    className="p-1.5 rounded-full text-slate-500 hover:text-amber-500 hover:bg-slate-100 dark:text-[#9ab1c7] dark:hover:bg-[#2b3c4e] transition-colors cursor-pointer"
                  >
                    <Star
                      className={`w-3.5 h-3.5 ${
                        msg.is_starred ? 'fill-amber-400 text-amber-400' : ''
                      }`}
                    />
                  </button>

                  {!isOutbound && (
                    <button
                      type="button"
                      onClick={() => onToggleRead(msg)}
                      title={
                        msg.is_read
                          ? tr('标为未读', 'Mark as unread')
                          : tr('标为已读', 'Mark as read')
                      }
                      className="p-1.5 rounded-full text-slate-500 hover:text-[#2481cc] hover:bg-slate-100 dark:text-[#9ab1c7] dark:hover:text-white dark:hover:bg-[#2b3c4e] transition-colors cursor-pointer"
                    >
                      {msg.is_read ? (
                        <Mail className="w-3.5 h-3.5" />
                      ) : (
                        <MailOpen className="w-3.5 h-3.5 text-[#3390ec]" />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      onDeleteMessage(msg);
                      setMobileMenuMsgId(null);
                    }}
                    title={tr('删除此消息', 'Delete message')}
                    className="p-1.5 rounded-full text-slate-500 hover:text-rose-500 hover:bg-rose-50 dark:text-[#9ab1c7] dark:hover:text-rose-300 dark:hover:bg-rose-950/30 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );

              // 共享收件箱来源胶囊（带 AllHub 稳定锚点）
              const accountBadgeNode =
                !isOutbound && activeChat.kind !== 'channel' ? (
                  <div className="inline-flex items-center gap-1 shrink-0">
                    {msg.mailbox && msg.mailbox.toUpperCase() !== 'INBOX' && (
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
                    <button
                      type="button"
                      data-allhub-bubble-account={msg.account_email}
                      onClick={() =>
                        handleCopyTextWithKey(msg.account_email, `acc:${msg.id}`)
                      }
                      title={(() => {
                        const subTo = extractDistinctToAddress(
                          msg.account_email,
                          msg.to_address
                        );
                        const routeLabel = subTo
                          ? `${msg.account_email} → ${subTo}`
                          : msg.account_email;
                        return tr(
                          `收件邮箱: ${routeLabel}（点击复制）`,
                          `Recipient mailbox: ${routeLabel} (Click to copy)`
                        );
                      })()}
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium max-w-[175px] truncate transition-colors cursor-pointer ${
                        copiedId === `acc:${msg.id}`
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-[#243447] dark:hover:bg-[#2d4057] text-slate-600 dark:text-[#9ab1c7]'
                      }`}
                    >
                      {copiedId === `acc:${msg.id}` ? (
                        <>
                          <Check className="w-2.5 h-2.5 shrink-0" />
                          <span className="truncate">{msg.account_email}</span>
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
                            {msg.account_name || msg.account_email.split('@')[0]}
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                ) : null;

              // 共享 OTP 卡片 + 确认链接按钮 + 附件芯片块
              const structuredExtras = (
                <>
                  {msg.otp_code && (
                    <div className="mt-2 rounded-xl overflow-hidden border border-emerald-200/90 dark:border-emerald-800/60 bg-emerald-50/90 dark:bg-emerald-950/45">
                      <div className="px-3 py-1.5 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <KeyRound className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <span className="text-[11px] text-emerald-800 dark:text-emerald-300 font-medium">
                            {tr('验证码', 'OTP')}
                          </span>
                        </div>
                        <span className="font-mono text-base font-bold tracking-widest text-emerald-950 dark:text-emerald-100 select-all tabular-nums">
                          {msg.otp_code}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyTextWithKey(msg.otp_code, msg.id)
                        }
                        className={`w-full py-1.5 text-xs font-semibold flex items-center justify-center gap-1.5 border-t transition-colors cursor-pointer tabular-nums ${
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
                                `已复制 ${msg.otp_code}`,
                                `Copied ${msg.otp_code}`
                              )}
                            </span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>
                              {tr(
                                `复制验证码 ${msg.otp_code}`,
                                `Copy OTP ${msg.otp_code}`
                              )}
                            </span>
                          </>
                        )}
                      </button>
                    </div>
                  )}

                  {isSafeHttpUrl(msg.verify_url) && (
                    <div className="mt-2 grid grid-cols-5 gap-1.5">
                      <a
                        href={msg.verify_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="col-span-3 py-1.5 px-2.5 rounded-xl bg-[#3390ec]/12 hover:bg-[#3390ec]/20 dark:bg-[#3390ec]/25 dark:hover:bg-[#3390ec]/35 text-[#1f78d1] dark:text-[#7cc4ff] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Link2 className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">
                          {tr('打开确认链接', 'Verify Link')}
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
                        className={`col-span-2 py-1.5 px-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                          isCopiedVerify
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-[#233344] dark:hover:bg-[#2b3f54] text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {isCopiedVerify ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            <span>{tr('已复制', 'Copied')}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>{tr('复制链接', 'Copy Link')}</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}

                  {msg.attachments.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {msg.attachments.map((att) => {
                        const badge = getAttachmentKindBadge(
                          att.filename,
                          att.content_type
                        );
                        return (
                          <a
                            key={att.id}
                            href={`/api/messages/${msg.id}/attachments/${att.id}`}
                            download={att.filename}
                            className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-black/4 hover:bg-black/8 dark:bg-black/22 dark:hover:bg-black/32 border border-black/5 dark:border-white/8 transition-colors max-w-full"
                          >
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${badge.cls}`}
                            >
                              {badge.ext}
                            </span>
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate max-w-[180px]">
                                {att.filename}
                              </div>
                              <div className="text-[10.5px] text-slate-500 dark:text-[#9ab1c7] tabular-nums">
                                {formatTGBytes(att.size)}
                              </div>
                            </div>
                            <Download className="w-3.5 h-3.5 text-[#3390ec] dark:text-[#6ab2f2] shrink-0" />
                          </a>
                        );
                      })}
                    </div>
                  )}
                </>
              );

              return (
                <React.Fragment key={msg.id}>
                  {showDateDivider && (
                    <div className="flex justify-center my-2 select-none">
                      <span className="px-3 py-0.5 rounded-full bg-black/25 dark:bg-[#182533]/88 backdrop-blur-xs text-white text-[11px] font-medium shadow-2xs">
                        {formatTGDatePill(msg.received_at)}
                      </span>
                    </div>
                  )}

                  {/* 快照式新消息蓝色分割条 */}
                  {showUnreadDivider && (
                    <div className="flex items-center gap-3 my-2.5 select-none">
                      <div className="h-px flex-1 bg-[#3390ec]/45 dark:bg-[#6ab2f2]/40" />
                      <span className="px-2.5 py-0.5 rounded-full bg-[#3390ec] text-white text-[11px] font-semibold shadow-2xs tabular-nums">
                        {tr(
                          `${activeUnreadBanner.count} 封新消息`,
                          `${activeUnreadBanner.count} new ${
                            activeUnreadBanner.count === 1
                              ? 'message'
                              : 'messages'
                          }`
                        )}
                      </span>
                      <div className="h-px flex-1 bg-[#3390ec]/45 dark:bg-[#6ab2f2]/40" />
                    </div>
                  )}

                  {chatDisplayMode === 'card' ? (
                    /* ───────── 模式 B：舒展「邮件卡片」视图（适合阅读表格/正式长信/内嵌信纸） ───────── */
                    <div className="group/msg relative w-full rounded-2xl bg-white dark:bg-[#182533] border border-slate-200/80 dark:border-white/8 shadow-xs p-4 transition-colors">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`w-9 h-9 rounded-full bg-gradient-to-br ${getAvatarGradient(
                              isOutbound
                                ? msg.account_email
                                : msg.from_address || msg.sender_key
                            )} text-white font-bold text-xs flex items-center justify-center shrink-0`}
                          >
                            {getAvatarInitials(
                              isOutbound
                                ? tr('我', 'Me')
                                : msg.from_name || msg.from_address,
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
                              data-allhub-outbound-account={
                                isOutbound ? msg.account_email : undefined
                              }
                              className="text-[11px] text-slate-500 dark:text-[#8fa2b7] truncate mt-0.5"
                            >
                              {isOutbound
                                ? `${tr('我', 'Me')} (${msg.account_email}) → ${
                                    msg.to_address
                                  }`
                                : `${msg.from_name || msg.from_address}${
                                    msg.from_name && msg.from_address
                                      ? ` <${msg.from_address}>`
                                      : ''
                                  }`}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <div className="flex items-center gap-1.5">
                            {accountBadgeNode}
                            <span className="text-[11px] text-slate-400 dark:text-[#8fa2b7] tabular-nums">
                              {formatTGBubbleTime(msg.received_at)}
                            </span>
                          </div>
                          <div className="opacity-95">{actionButtons}</div>
                        </div>
                      </div>

                      {transErr && (
                        <div className="mt-2 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-[11px] text-rose-600 dark:text-rose-300">
                          {transErr}
                        </div>
                      )}

                      {showNativeRich ? (
                        <div className="mt-3">
                          {activeRichHTML ? (
                            <NativeRichMailBody
                              messageId={msg.id}
                              html={activeRichHTML}
                              variant={isOriginalMode ? 'original' : 'rich'}
                              attachments={msg.attachments}
                              resolvedTheme={resolvedTheme}
                              allowRemoteImages={allowRemoteImages}
                              expanded={expanded}
                              forceCollapsible={Boolean(
                                msg.html_truncated && fullHTMLById[msg.id] === undefined
                              )}
                              loadingFullContent={Boolean(loadingFullTextIds[msg.id])}
                              collapseMaxHeight={CARD_RICH_COLLAPSE_MAX_PX}
                              collapseTriggerHeight={CARD_RICH_COLLAPSE_TRIGGER_PX}
                              onToggleExpand={() => handleExpandText(msg, expanded)}
                              onContentResize={handleRichContentResize}
                              expandLabel={tr('展开正文 ▾', 'Expand body ▾')}
                              collapseLabel={tr('收起正文 ▴', 'Collapse ▴')}
                              loadingLabel={tr('加载全文…', 'Loading…')}
                            />
                          ) : (
                            <div className="py-3 flex items-center gap-2 text-xs text-slate-400 dark:text-[#8fa2b7]">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>{tr('正在加载富文本正文…', 'Loading rich content…')}</span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <>
                          {displayedText && (
                            <div
                              className={`mt-3 text-[13.5px] text-slate-700 dark:text-[#e6eff7] leading-relaxed whitespace-pre-wrap break-words ${
                                isLongText && !expanded ? 'tg-fade-mask pb-2' : ''
                              }`}
                            >
                              {renderLinkedText(displayedText)}
                            </div>
                          )}

                          {isLongText && (
                            <div className="mt-1.5 flex items-center justify-center">
                              <button
                                type="button"
                                onClick={() => handleExpandText(msg, expanded)}
                                className="px-3 py-0.5 rounded-full bg-slate-100/90 hover:bg-slate-200/80 dark:bg-[#243447] dark:hover:bg-[#2e4259] text-[11px] font-semibold text-[#2481cc] dark:text-[#7cc4ff] shadow-2xs transition-colors cursor-pointer"
                              >
                                {loadingFullTextIds[msg.id]
                                  ? tr('加载全文…', 'Loading…')
                                  : expanded
                                  ? tr('收起正文 ▴', 'Collapse ▴')
                                  : tr('展开正文 ▾', 'Expand body ▾')}
                              </button>
                            </div>
                          )}
                        </>
                      )}

                      {msg.has_html && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-2">
                          <div className="inline-flex items-center p-0.5 rounded-full bg-slate-100 dark:bg-[#243447] text-[11px]">
                            {(
                              [
                                {
                                  key: 'original',
                                  label: tr('原信排版', 'Original'),
                                },
                                { key: 'rich', label: tr('富文本', 'Rich') },
                                { key: 'plain', label: tr('纯文本', 'Plain') },
                              ] as const
                            ).map((opt) => {
                              const active = effectiveBodyMode === opt.key;
                              return (
                                <button
                                  key={opt.key}
                                  type="button"
                                  onClick={() =>
                                    setRichModeOverrideIds((prev) => ({
                                      ...prev,
                                      [msg.id]: opt.key,
                                    }))
                                  }
                                  className={`px-2 py-0.5 rounded-full font-medium transition-colors cursor-pointer ${
                                    active
                                      ? 'bg-white dark:bg-[#344d67] text-[#2481cc] dark:text-white shadow-2xs'
                                      : 'text-slate-500 dark:text-[#9ab1c7] hover:text-slate-800 dark:hover:text-white'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>

                          <button
                            type="button"
                            onClick={() => onOpenHTMLModal(msg)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-[#2481cc] dark:text-[#8fa2b7] dark:hover:text-[#7cc4ff] cursor-pointer"
                          >
                            <span>{tr('全屏窗口', 'Full modal')}</span>
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        </div>
                      )}

                      {structuredExtras}
                    </div>
                  ) : (
                    /* ───────── 模式 A：轻盈自适应「聊天气泡」视图（默认） ───────── */
                    <div
                      className={`group/msg relative flex items-end gap-2 ${
                        isOutbound ? 'justify-end' : 'justify-start'
                      }`}
                    >
                      {/* 频道或 Bot 聚合流左侧小头像 */}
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
                          showNativeRich && isOriginalMode
                            ? 'min-w-[264px] sm:min-w-[380px] max-w-[96%] sm:max-w-[92%]'
                            : showNativeRich
                            ? 'min-w-[248px] sm:min-w-[330px] max-w-[95%] sm:max-w-[85%]'
                            : hasRichExtras
                            ? 'min-w-[264px] sm:min-w-[330px] max-w-[90%] sm:max-w-[75%]'
                            : 'min-w-[144px] max-w-[90%] sm:max-w-[75%]'
                        } px-3.5 py-2 shadow-xs border transition-colors ${
                          isOutbound
                            ? 'rounded-2xl rounded-br-sm bg-[#eeffde] dark:bg-[#2b5278] border-emerald-200/70 dark:border-[#396896]'
                            : 'rounded-2xl rounded-bl-sm bg-white dark:bg-[#182533] border-black/5 dark:border-white/6'
                        }`}
                      >
                        {/* 桌面端悬停浮动操作胶囊（不占气泡固定纵向空间） */}
                        <div
                          className={`${
                            showMobileActions
                              ? 'flex'
                              : 'hidden md:group-hover/msg:flex'
                          } absolute -top-4 ${
                            isOutbound ? 'left-2' : 'right-2'
                          } z-20`}
                        >
                          {actionButtons}
                        </div>

                        {/* 仅在需要区分多收件号、发件身份或频道发言人时渲染紧凑顶行 */}
                        {(isOutbound ||
                          showSenderHeader ||
                          (accounts.length > 1 &&
                            activeChat.kind !== 'channel') ||
                          (msg.mailbox &&
                            msg.mailbox.toUpperCase() !== 'INBOX')) && (
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <div className="min-w-0 flex items-center gap-1.5">
                              {isOutbound ? (
                                <span
                                  data-allhub-outbound-account={
                                    msg.account_email
                                  }
                                  className="text-[11px] font-semibold text-emerald-700 dark:text-[#9bd4ff] truncate"
                                >
                                  {tr('我', 'Me')}
                                  {accounts.length > 1
                                    ? ` (${
                                        msg.account_name ||
                                        msg.account_email.split('@')[0]
                                      })`
                                    : ''}{' '}
                                  → {msg.to_address}
                                </span>
                              ) : showSenderHeader ? (
                                <span className="text-xs font-semibold text-[#2481cc] dark:text-[#6ab2f2] truncate">
                                  {msg.from_name ||
                                    msg.from_address ||
                                    tr('未知发件人', 'Unknown sender')}
                                </span>
                              ) : null}
                            </div>

                            <div className="flex items-center gap-1 shrink-0 ml-auto">
                              {accountBadgeNode}
                              {/* 移动端轻触呼出菜单锚点 */}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMobileMenuMsgId((prev) =>
                                    prev === msg.id ? null : msg.id
                                  );
                                }}
                                className="md:hidden p-0.5 rounded text-slate-400 dark:text-[#8fa2b7]"
                              >
                                <MoreHorizontal className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        )}

                        {/* 邮件主题：同一对话连续同主题回复自动折叠重复 Re: 标题 */}
                        {!isRepeatedSubject && (
                          <div className="flex items-start justify-between gap-2 mb-1 pb-1 border-b border-black/5 dark:border-white/8">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <Mail className="w-3 h-3 text-[#3390ec] dark:text-[#6ab2f2] shrink-0" />
                              <span className="text-[13px] font-semibold text-slate-900 dark:text-white leading-snug break-words">
                                {isTranslatedOpen && msg.translated_subject
                                  ? msg.translated_subject
                                  : msg.subject ||
                                    tr('（无主题）', '(No subject)')}
                              </span>
                            </div>

                            {accounts.length <= 1 &&
                              !isOutbound &&
                              !showSenderHeader && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setMobileMenuMsgId((prev) =>
                                      prev === msg.id ? null : msg.id
                                    );
                                  }}
                                  className="md:hidden p-0.5 rounded text-slate-400 dark:text-[#8fa2b7] shrink-0"
                                >
                                  <MoreHorizontal className="w-3.5 h-3.5" />
                                </button>
                              )}
                          </div>
                        )}

                        {/* 正文区域：默认原生安全富文本渲染，短文完整直出，仅超长正文折叠 */}
                        {showNativeRich ? (
                          <div className="my-0.5">
                            {activeRichHTML ? (
                              <NativeRichMailBody
                                messageId={msg.id}
                                html={activeRichHTML}
                                variant={isOriginalMode ? 'original' : 'rich'}
                                attachments={msg.attachments}
                                resolvedTheme={resolvedTheme}
                                allowRemoteImages={allowRemoteImages}
                                expanded={expanded}
                                forceCollapsible={Boolean(
                                  msg.html_truncated &&
                                    fullHTMLById[msg.id] === undefined
                                )}
                                loadingFullContent={Boolean(
                                  loadingFullTextIds[msg.id]
                                )}
                                collapseMaxHeight={BUBBLE_RICH_COLLAPSE_MAX_PX}
                                collapseTriggerHeight={
                                  BUBBLE_RICH_COLLAPSE_TRIGGER_PX
                                }
                                onToggleExpand={() =>
                                  handleExpandText(msg, expanded)
                                }
                                onContentResize={handleRichContentResize}
                                expandLabel={tr('展开正文 ▾', 'Expand body ▾')}
                                collapseLabel={tr('收起正文 ▴', 'Collapse ▴')}
                                loadingLabel={tr('加载全文…', 'Loading…')}
                              />
                            ) : (
                              <div className="py-2 flex items-center gap-2 text-xs text-slate-400 dark:text-[#8fa2b7]">
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>
                                  {tr(
                                    '正在加载富文本正文…',
                                    'Loading rich content…'
                                  )}
                                </span>
                              </div>
                            )}
                          </div>
                        ) : (
                          <>
                            {displayedText && (
                              <div
                                className={`text-[13.5px] text-slate-800 dark:text-[#e9f1f8] leading-relaxed whitespace-pre-wrap break-words ${
                                  isLongText && !expanded
                                    ? 'tg-fade-mask pb-2'
                                    : ''
                                }`}
                              >
                                {renderLinkedText(displayedText)}
                              </div>
                            )}

                            {isLongText && (
                              <div className="mt-1 flex items-center justify-center">
                                <button
                                  type="button"
                                  onClick={() => handleExpandText(msg, expanded)}
                                  className="px-3 py-0.5 rounded-full bg-slate-100/90 hover:bg-slate-200/80 dark:bg-[#243447] dark:hover:bg-[#2e4259] text-[11px] font-semibold text-[#2481cc] dark:text-[#7cc4ff] shadow-2xs transition-colors cursor-pointer"
                                >
                                  {loadingFullTextIds[msg.id]
                                    ? tr('加载全文…', 'Loading…')
                                    : expanded
                                    ? tr('收起正文 ▴', 'Collapse ▴')
                                    : tr('展开正文 ▾', 'Expand body ▾')}
                                </button>
                              </div>
                            )}
                          </>
                        )}

                        {transErr && (
                          <div className="mt-1.5 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-[11px] text-rose-600 dark:text-rose-300">
                            {transErr}
                          </div>
                        )}

                        {structuredExtras}

                        {/* 紧凑轻盈的右下角状态、单封排版切换与原信窗口尾注 */}
                        <div className="mt-1 flex items-center justify-between gap-3 select-none">
                          <div className="flex items-center gap-2 min-w-0 flex-wrap">
                            {msg.has_html && (
                              <>
                                {(
                                  [
                                    {
                                      key: 'original',
                                      label: tr('原信排版', 'Orig'),
                                    },
                                    {
                                      key: 'rich',
                                      label: tr('富文本', 'Rich'),
                                    },
                                    {
                                      key: 'plain',
                                      label: tr('纯文本', 'Plain'),
                                    },
                                  ] as const
                                ).map((opt) => {
                                  const active = effectiveBodyMode === opt.key;
                                  return (
                                    <button
                                      key={opt.key}
                                      type="button"
                                      onClick={() =>
                                        setRichModeOverrideIds((prev) => ({
                                          ...prev,
                                          [msg.id]: opt.key,
                                        }))
                                      }
                                      className={`text-[11px] transition-colors cursor-pointer ${
                                        active
                                          ? 'font-semibold text-[#2481cc] dark:text-[#7cc4ff]'
                                          : 'font-medium text-slate-400 hover:text-[#2481cc] dark:text-[#7f91a4] dark:hover:text-[#7cc4ff] hover:underline'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                                <button
                                  type="button"
                                  onClick={() => onOpenHTMLModal(msg)}
                                  title={tr(
                                    '在独立大窗口中打开原信排版',
                                    'Open in full modal window'
                                  )}
                                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-slate-400 hover:text-[#2481cc] dark:text-[#7f91a4] dark:hover:text-[#7cc4ff] cursor-pointer"
                                >
                                  <ExternalLink className="w-2.5 h-2.5" />
                                </button>
                              </>
                            )}
                            {isTranslatedOpen && (
                              <button
                                type="button"
                                onClick={() => handleToggleBubbleTranslate(msg)}
                                className="text-[10.5px] font-medium text-[#3390ec] dark:text-[#6ab2f2] hover:underline cursor-pointer"
                              >
                                {tr('已译 · 看原文', 'Translated · Original')}
                              </button>
                            )}
                          </div>

                          <div className="flex items-center gap-1 text-[11px] text-slate-400 dark:text-[#8fa2b7] ml-auto tabular-nums">
                            {msg.is_starred && (
                              <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
                            )}
                            <span>{formatTGBubbleTime(msg.received_at)}</span>
                            {msg.is_read || isOutbound ? (
                              <CheckCheck
                                className={`w-3.5 h-3.5 ${
                                  isOutbound
                                    ? 'text-emerald-600 dark:text-[#7cc4ff]'
                                    : 'text-[#3390ec] dark:text-[#6ab2f2]'
                                }`}
                              />
                            ) : (
                              <Check className="w-3.5 h-3.5 text-[#3390ec]" />
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </React.Fragment>
              );
            })
          )}
        </div>
      </div>

      {/* 右下角悬浮「回到底部 ↓」按钮 */}
      {(showScrollBottom || newBelowCount > 0) && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          title={tr('回到底部最新消息', 'Jump to latest message')}
          className="absolute right-5 bottom-22 z-20 w-10 h-10 rounded-full bg-white dark:bg-[#243447] text-slate-700 dark:text-white shadow-lg border border-slate-200/80 dark:border-[#32465e] flex items-center justify-center hover:scale-105 transition-transform cursor-pointer"
        >
          <ArrowDown className="w-4 h-4" />
          {newBelowCount > 0 && (
            <span className="absolute -top-1.5 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#3390ec] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
              {newBelowCount}
            </span>
          )}
        </button>
      )}

      {/* 底部：Lite 版 / OTP Bot 只读快捷栏 vs Full 版圆角船坞式引用回复框 (.dock) */}
      {isOTPBot || IS_LITE_EDITION ? (
        <footer className="min-h-13 px-3 sm:px-6 py-2 safe-area-bottom bg-white/95 dark:bg-[#17212b]/95 backdrop-blur-md border-t border-slate-200/80 dark:border-[#0e1621] shrink-0">
          <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 text-xs text-slate-500 dark:text-[#8fa2b7] tabular-nums">
              {isOTPBot && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 text-[11px] font-semibold shrink-0">
                  <KeyRound className="w-3 h-3" />
                  <span>{tr('验证码聚合', 'OTP Feed')}</span>
                </span>
              )}
              <span className="truncate text-[11px] text-slate-500 dark:text-[#7f91a4]">
                {isOTPBot
                  ? tr(`共 ${total} 条验证码`, `${total} OTPs total`)
                  : tr(`共 ${total} 封邮件`, `${total} emails total`)}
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
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors cursor-pointer tabular-nums"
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
        /* Full 版圆角悬浮船坞式回复框（借鉴 ChatInbox Floating Dock） */
        <form
          onSubmit={handleSendReply}
          className="px-2.5 sm:px-6 pb-2.5 pt-1 safe-area-bottom shrink-0 z-10"
        >
          <div className="max-w-3xl mx-auto rounded-2xl bg-white/96 dark:bg-[#17212b]/96 backdrop-blur-md border border-slate-200/90 dark:border-[#243447] shadow-md overflow-hidden">
            {/* 船坞顶部：柔和同色系回复上下文胶囊条 + 发件身份切换 */}
            <div className="m-1.5 mb-0 px-2.5 py-1.5 rounded-xl bg-[#3390ec]/8 dark:bg-[#243447]/75 border border-[#3390ec]/18 dark:border-[#396896]/35 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <Reply className="w-3.5 h-3.5 text-[#3390ec] dark:text-[#6ab2f2] shrink-0" />
                <span className="font-semibold text-[#2481cc] dark:text-[#7cc4ff] shrink-0">
                  {headerTitle}
                </span>
                {defaultReplyTarget?.subject && (
                  <span className="text-slate-500 dark:text-[#9ab1c7] truncate">
                    · {defaultReplyTarget.subject}
                  </span>
                )}
                {quotedMsg && (
                  <button
                    type="button"
                    onClick={() => setQuotedMsg(null)}
                    title={tr('取消指定引用，恢复默认回复最新邮件', 'Clear quote')}
                    className="p-0.5 rounded-full hover:bg-black/8 dark:hover:bg-white/10 text-slate-400 cursor-pointer shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                {accounts.length > 0 && (
                  <select
                    value={replyFromAccountId}
                    onChange={(e) =>
                      setReplyFromAccountId(Number(e.target.value))
                    }
                    title={tr('选择发件邮箱身份', 'Choose sender mailbox')}
                    className="max-w-[156px] px-2 py-0.5 rounded-full bg-white/85 dark:bg-[#17212b]/85 border border-slate-200/80 dark:border-[#2e3f52] text-[10.5px] font-medium text-slate-700 dark:text-slate-200 outline-none truncate cursor-pointer"
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.display_name || a.email}
                      </option>
                    ))}
                  </select>
                )}

                {(activeChat.kind === 'channel' ||
                  !replyToEmail ||
                  showRecipientEdit) && (
                  <input
                    type="email"
                    value={replyToEmail}
                    onChange={(e) => setReplyToEmail(e.target.value)}
                    placeholder={tr('收件人邮箱...', 'To email...')}
                    className="w-36 sm:w-44 px-2 py-0.5 rounded-full bg-white/85 dark:bg-[#17212b]/85 border border-slate-200/80 dark:border-[#2e3f52] text-[10.5px] text-slate-800 dark:text-slate-100 outline-none focus:border-[#3390ec]"
                  />
                )}

                <button
                  type="button"
                  onClick={() => setShowSubjectInput((v) => !v)}
                  className="px-1.5 py-0.5 rounded-full text-[10.5px] font-medium text-[#2481cc] dark:text-[#6ab2f2] hover:bg-[#3390ec]/10 cursor-pointer"
                >
                  {showSubjectInput
                    ? tr('收起主题', 'Hide Subj')
                    : tr('改主题', 'Subject')}
                </button>

                {onOpenComposeWithDraft && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenComposeWithDraft(replyToEmail, replyFromAccountId)
                    }
                    title={tr('在独立大窗口中撰写', 'Open in compose window')}
                    className="p-1 rounded-full text-slate-500 hover:text-[#2481cc] dark:text-[#8fa2b7] dark:hover:text-white cursor-pointer"
                  >
                    <Maximize2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {showSubjectInput && (
              <div className="px-3 pt-1.5">
                <input
                  type="text"
                  value={replySubject}
                  onChange={(e) => setReplySubject(e.target.value)}
                  placeholder={tr(
                    '可选：填写新邮件主题（留空默认 Re: 上一封主题）',
                    'Optional: Custom subject (defaults to Re: previous)'
                  )}
                  className="w-full px-2.5 py-1 rounded-lg text-xs bg-slate-100 dark:bg-[#242f3d] text-slate-900 dark:text-white outline-none focus:ring-1 focus:ring-[#3390ec]"
                />
              </div>
            )}

            {replyFiles.length > 0 && (
              <div className="px-3 pt-1.5 flex flex-wrap gap-1.5">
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
              <div className="px-3 pt-1 text-[11px] text-rose-600 dark:text-rose-400">
                {sendErr}
              </div>
            )}

            {/* 船坞主输入行 */}
            <div className="px-2 py-1.5 flex items-end gap-1.5">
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
                className="w-9 h-9 rounded-full text-slate-500 hover:text-[#2481cc] hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:text-white dark:hover:bg-[#242f3d] flex items-center justify-center transition-colors shrink-0 cursor-pointer"
              >
                <Paperclip className="w-4 h-4" />
              </button>

              <textarea
                ref={replyInputRef}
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
                  `回复 ${headerTitle}...（⌘+Enter 发送）`,
                  `Reply to ${headerTitle}... (⌘+Enter to send)`
                )}
                className="flex-1 max-h-28 py-2 px-1.5 bg-transparent text-xs sm:text-[13.5px] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-[#6c7883] outline-none resize-none leading-relaxed"
              />

              <button
                type="submit"
                disabled={
                  sendingReply ||
                  (!replyText.trim() && replyFiles.length === 0)
                }
                title={tr('通过 SMTP 发送回信', 'Send reply via SMTP')}
                className="w-9 h-9 rounded-full bg-[#3390ec] hover:bg-[#2881d8] disabled:bg-slate-200 dark:disabled:bg-[#242f3d] disabled:text-slate-400 dark:disabled:text-[#6c7883] text-white flex items-center justify-center shadow-xs shrink-0 transition-all cursor-pointer"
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
