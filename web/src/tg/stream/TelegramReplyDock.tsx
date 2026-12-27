import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  Bell,
  BellOff,
  Bug,
  Check,
  CheckCheck,
  ChevronDown,
  Copy,
  ExternalLink,
  HelpCircle,
  KeyRound,
  Lightbulb,
  Link2,
  Loader2,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  SquarePen,
  X,
} from 'lucide-react';
import {
  api,
  type Account,
  type Attachment,
  type ChatBubbleMessage,
  type MessageSummary,
  type OutboxItemSummary,
  type OutgoingAttachmentInput,
  type SenderThread,
  type TGPrefAction,
} from '../../api/client';
import { ComposeAttachmentStrip } from '../../components/ComposeAttachmentStrip';
import { CompactAccountLabelText } from '../../components/CompactAccountLabelText';
import { formatAccountCompactLabel } from '../../utils/accountCompactLabel';
import {
  getAttachmentPreviewKind,
} from '../../components/AttachmentPreviewModal';
import { VideoThumbnailPreview } from '../../components/VideoThumbnailPreview';
import {
  FeedbackDiagnosticControl,
  isDiagnosticLogFile,
} from '../../components/FeedbackDiagnosticControl';
import {
  FeedbackVersionPicker,
  useFeedbackVersionState,
} from '../../components/FeedbackVersionPicker';
import { getProviderDotColor } from '../../components/ProviderBadge';
import { IS_LITE_EDITION } from '../../edition';
import { useRetainedValue } from '../../hooks/useAnimeMotion';
import { useI18n } from '../../i18n';
import { triggerMicroFeedback } from '../../utils/animeMotion';
import {
  MAX_OUTGOING_ATTACHMENT_BYTES,
  MAX_OUTGOING_ATTACHMENT_COUNT,
  resolveClipboardFilePaste,
  validateOutgoingAttachmentAddition,
} from '../../utils/clipboardFiles';
import { extractQuotedMessagePreview } from '../../utils/composeAttachments';
import {
  deduplicateAttachmentFiles,
  defaultDraftAttachmentStore,
} from '../../utils/composeDraftStore';
import {
  PANE_TRANSITION_SETTLED_EVENT,
  isPaneTransitioning,
} from '../../utils/paneMotionCoordinator';
import { formatTGBytes } from '../tgUtils';
import {
  canSubmitReplyDock,
  extractEmailAddresses,
  formatReplySubject,
  resolveReplyDockContinuationAnchor,
  resolveReplyDockEffectiveSubject,
  resolveReplyDockReplyToMsgId,
  resolveReplyDockRouteBadge,
  resolveReplyDockSenderOverride,
  resolveReplyDockTargetEmail,
} from '../../utils/mailReply';
import type { ComposeUndoSnapshot } from '../TelegramComposeModal';
import {
  applyFeedbackVersionToOutgoing,
  applyOfficialFeedbackQuickTopicPrefix,
  detectOfficialFeedbackQuickTopicKey,
  formatFeedbackVersionCompactLabel,
  formatFeedbackVersionSummary,
  getOfficialFeedbackQuickTopics,
  isFeedbackVersionCustomized,
  isOfficialFeedbackEmail,
  pickFeedbackSenderAccountId,
  type FeedbackQuickTopicKey,
  type FeedbackVersionSelection,
} from '../../utils/officialFeedback';
import type { ActiveChatTarget } from '../TelegramChatList';

interface StoredReplyDockDraft {
  text: string;
  subject?: string;
  attachmentCount?: number;
  feedbackVersion?: FeedbackVersionSelection;
  updatedAt: number;
}

function getReplyDockDraftKey(identity: string): string {
  return `mh_tg_reply_draft:${identity}`;
}

function readReplyDockDraft(identity: string): StoredReplyDockDraft | null {
  if (!identity) return null;
  try {
    const raw =
      sessionStorage.getItem(getReplyDockDraftKey(identity)) ||
      localStorage.getItem(getReplyDockDraftKey(identity));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredReplyDockDraft;
    if (
      parsed &&
      (parsed.text?.trim() ||
        parsed.subject?.trim() ||
        (parsed.attachmentCount ?? 0) > 0 ||
        Boolean(parsed.feedbackVersion))
    ) {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

function writeReplyDockDraft(
  identity: string,
  text: string,
  subject: string,
  attachmentCount = 0,
  feedbackVersion?: FeedbackVersionSelection
): void {
  if (!identity) return;
  const key = getReplyDockDraftKey(identity);
  try {
    if (
      !text.trim() &&
      !subject.trim() &&
      attachmentCount <= 0 &&
      !feedbackVersion
    ) {
      sessionStorage.removeItem(key);
      localStorage.removeItem(key);
    } else {
      const serialized = JSON.stringify({
        text,
        subject,
        attachmentCount,
        feedbackVersion,
        updatedAt: Date.now(),
      } satisfies StoredReplyDockDraft);
      sessionStorage.setItem(key, serialized);
      localStorage.setItem(key, serialized);
    }
  } catch {
    // ignore storage quota errors
  }
}

function clearReplyDockDraft(identity: string): void {
  if (!identity) return;
  const key = getReplyDockDraftKey(identity);
  try {
    sessionStorage.removeItem(key);
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
  void defaultDraftAttachmentStore.removeFiles(key);
}

interface TelegramReplyDockProps {
  activeChat: ActiveChatTarget;
  chatIdentity: string;
  headerTitle: string;
  isOTPBot: boolean;
  total: number;
  unreadInLoaded: number;
  currentSenderThread?: SenderThread | null;
  accounts: Account[];
  orderedMessages: ChatBubbleMessage[];
  latestOTPMessage: ChatBubbleMessage | null;
  latestVerifyMessage: ChatBubbleMessage | null;
  copiedId: string | number | null;
  quotedMsg: ChatBubbleMessage | null;
  quotedSelectionNonce?: number;
  replyInputRef: React.RefObject<HTMLTextAreaElement | null>;
  inspectorOpen?: boolean;
  presetSubjectRequest?: { text: string; nonce: number } | null;
  onToggleInspector?: () => void;
  onClearQuotedMsg: (targetIdentity?: string) => void;
  onJumpToMessage?: (targetId: number) => void;
  onPreviewQuotedAttachment?: (messageId: number, att: Attachment) => void;
  onCopyTextWithKey: (val: string, key: string | number) => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  onMarkChatAllRead: () => void;
  onOpenComposeWithDraft?: (
    presetTo?: string,
    defaultAccountId?: number,
    draftBody?: string,
    draftSubject?: string,
    draftFiles?: File[],
    options?: {
      feedbackVersion?: FeedbackVersionSelection;
      fallbackSubject?: string;
      replyToMsgId?: number;
      defaultIdentityId?: number;
      defaultFromEmail?: string;
      defaultFromName?: string;
      defaultReplyTo?: string;
    }
  ) => void;
  onSentMessage: (
    sent: MessageSummary,
    context?: { stillInOriginChat?: boolean }
  ) => void;
  onQueued?: (queued: OutboxItemSummary, snapshot: ComposeUndoSnapshot) => void;
}

export const TelegramReplyDock: React.FC<TelegramReplyDockProps> = ({
  activeChat,
  chatIdentity,
  headerTitle,
  isOTPBot,
  total,
  unreadInLoaded,
  currentSenderThread,
  accounts,
  orderedMessages,
  latestOTPMessage,
  latestVerifyMessage,
  copiedId,
  quotedMsg,
  quotedSelectionNonce,
  replyInputRef,
  inspectorOpen,
  presetSubjectRequest,
  onToggleInspector,
  onClearQuotedMsg,
  onJumpToMessage,
  onPreviewQuotedAttachment,
  onCopyTextWithKey,
  onPrefAction,
  onMarkChatAllRead,
  onOpenComposeWithDraft,
  onSentMessage,
  onQueued,
}) => {
  const { tr } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const subjectInputRef = useRef<HTMLInputElement | null>(null);
  const recipientInputRef = useRef<HTMLInputElement | null>(null);
  const sendBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastAppliedQuoteNonceRef = useRef<number>(quotedSelectionNonce ?? 0);
  const lastAppliedPresetNonceRef = useRef<number>(0);

  const [replyFromAccountId, setReplyFromAccountId] = useState<number>(0);
  const [routeMenuChatKey, setRouteMenuChatKey] = useState<string | null>(
    null
  );
  const [manualReplyTo, setManualReplyTo] = useState<{
    identity: string;
    value: string;
  } | null>(null);
  const [replySubject, setReplySubject] = useState<string>('');
  const [subjectFocused, setSubjectFocused] = useState(false);
  const [subjectOverflow, setSubjectOverflow] = useState(false);
  const [isNewTopicMode, setIsNewTopicMode] = useState(false);
  const [recipientEditChatKey, setRecipientEditChatKey] = useState<
    string | null
  >(null);
  const [replyText, setReplyText] = useState('');
  const [replyFiles, setReplyFiles] = useState<File[]>([]);
  const [sendingReply, setSendingReply] = useState(false);
  const [sendErr, setSendErr] = useState('');
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const routeMenuOpen = routeMenuChatKey === chatIdentity;
  const showRecipientEdit = recipientEditChatKey === chatIdentity;
  const resolvedAutoReplyTo = useMemo(
    () =>
      IS_LITE_EDITION || isOTPBot
        ? ''
        : resolveReplyDockTargetEmail({
            activeChat,
            orderedMessages,
            quotedMsg,
          }),
    [activeChat, isOTPBot, orderedMessages, quotedMsg]
  );
  const replyToEmail =
    manualReplyTo && manualReplyTo.identity === chatIdentity
      ? manualReplyTo.value
      : resolvedAutoReplyTo;
  const feedbackVersionState = useFeedbackVersionState();
  const isOfficialFeedbackTarget =
    activeChat.kind === 'sender'
      ? isOfficialFeedbackEmail(
          replyToEmail || activeChat.senderAddress || activeChat.senderKey
        )
      : isOfficialFeedbackEmail(replyToEmail);
  const persistedFeedbackVersion =
    isOfficialFeedbackTarget && feedbackVersionState.isCustomized
      ? feedbackVersionState.selection
      : undefined;
  const [failedQuotedImageIds, setFailedQuotedImageIds] = useState<
    Record<number, boolean>
  >({});

  useEffect(() => {
    setFailedQuotedImageIds({});
  }, [quotedMsg?.id]);

  const retainedQuotedMsg = useRetainedValue(quotedMsg);
  const quotedPreview = useMemo(
    () =>
      quotedMsg
        ? extractQuotedMessagePreview(quotedMsg, failedQuotedImageIds)
        : null,
    [quotedMsg, failedQuotedImageIds]
  );
  const retainedQuotedPreview = useMemo(
    () =>
      retainedQuotedMsg
        ? extractQuotedMessagePreview(retainedQuotedMsg, failedQuotedImageIds)
        : null,
    [retainedQuotedMsg, failedQuotedImageIds]
  );
  const routeMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const userEditedReplyFromRef = useRef(false);
  const userEditedSubjectRef = useRef(false);
  const replyLoadGenRef = useRef(0);
  const sendingIdentitiesRef = useRef<Set<string>>(new Set());
  const latestChatIdentityRef = useRef(chatIdentity);
  latestChatIdentityRef.current = chatIdentity;

  const continuationAnchor = resolveReplyDockContinuationAnchor({
    activeChat,
    orderedMessages,
    quotedMsg,
    isNewTopicMode,
  });

  const defaultContinuedSubject = (() => {
    if (isNewTopicMode || activeChat.kind === 'otp_bot') return '';
    if (continuationAnchor?.subject?.trim()) {
      return formatReplySubject(continuationAnchor.subject);
    }
    if (
      activeChat.kind === 'sender' &&
      orderedMessages.length === 0 &&
      currentSenderThread?.last_subject?.trim()
    ) {
      return formatReplySubject(currentSenderThread.last_subject);
    }
    return '';
  })();

  // 跨会话切换时自动恢复目标会话未发出的回信草稿（含粘贴截图与附件）；无草稿时进入默认续接态
  useEffect(() => {
    const myGen = ++replyLoadGenRef.current;
    setRouteMenuChatKey(null);
    setIsNewTopicMode(false);
    setRecipientEditChatKey(null);
    setManualReplyTo(null);
    setSendErr('');
    setSendingReply(sendingIdentitiesRef.current.has(chatIdentity));
    setIsDraggingFiles(false);
    userEditedReplyFromRef.current = false;
    userEditedSubjectRef.current = false;

    if (!IS_LITE_EDITION && !isOTPBot && chatIdentity) {
      const targetIdentity = chatIdentity;
      const draftKey = getReplyDockDraftKey(targetIdentity);
      const targetIsOfficial =
        activeChat.kind === 'sender'
          ? isOfficialFeedbackEmail(
              activeChat.senderAddress || activeChat.senderKey
            )
          : false;
      const rawCachedFiles =
        defaultDraftAttachmentStore.getMemoryFiles(draftKey) || [];
      const cachedFiles = targetIsOfficial
        ? rawCachedFiles
        : rawCachedFiles.filter((f) => !isDiagnosticLogFile(f));
      setReplyFiles(cachedFiles);

      const saved = readReplyDockDraft(targetIdentity);
      if (
        cachedFiles.length === 0 &&
        ((saved?.attachmentCount ?? 0) > 0 || !saved)
      ) {
        void defaultDraftAttachmentStore
          .loadFiles(draftKey)
          .then((restored) => {
            if (
              replyLoadGenRef.current !== myGen ||
              latestChatIdentityRef.current !== targetIdentity
            ) {
              return;
            }
            const usable = targetIsOfficial
              ? restored
              : restored.filter((f) => !isDiagnosticLogFile(f));
            if (usable.length > 0) {
              setReplyFiles((prev) =>
                prev.length > 0
                  ? deduplicateAttachmentFiles(usable, prev)
                  : usable
              );
            }
          })
          .catch(() => undefined);
      }

      if (saved) {
        setReplyText(saved.text || '');
        const savedSubj = saved.subject || '';
        setReplySubject(savedSubj);
        userEditedSubjectRef.current = Boolean(savedSubj.trim());
        feedbackVersionState.applyExternalSelection(
          saved.feedbackVersion ?? null
        );
        return;
      }
    } else {
      setReplyFiles([]);
    }
    feedbackVersionState.resetToDetected();
    setReplyText('');
    setReplySubject('');
  }, [
    chatIdentity,
    isOTPBot,
    feedbackVersionState.applyExternalSelection,
    feedbackVersionState.resetToDetected,
  ]);

  // 点击外部区域或按下 Esc 时收起发/收件路由浮层（若内嵌反馈版本 Portal 浮层正展开，先由其处理）
  useEffect(() => {
    if (!routeMenuOpen) return;
    const handlePointerDown = (ev: MouseEvent) => {
      const target = ev.target as Element | null;
      if (target?.closest?.('[data-feedback-version-popover="1"]')) {
        return;
      }
      if (
        routeMenuWrapRef.current &&
        !routeMenuWrapRef.current.contains(ev.target as Node)
      ) {
        setRouteMenuChatKey(null);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (document.querySelector('[data-feedback-version-popover="1"]')) {
          return;
        }
        ev.stopPropagation();
        setRouteMenuChatKey(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [routeMenuOpen]);

  // 检测长主题是否超出输入框可见宽度，用于在非聚焦态平滑渐隐尾部文字（消除半字硬切观感）
  useLayoutEffect(() => {
    const el = subjectInputRef.current;
    if (!el) {
      setSubjectOverflow(false);
      return;
    }
    const measure = () => {
      setSubjectOverflow(el.scrollWidth > el.clientWidth + 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    let pendingAfterPane = false;
    const onPaneSettled = () => {
      if (!pendingAfterPane) return;
      pendingAfterPane = false;
      measure();
    };
    window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onPaneSettled);
    const ro = new ResizeObserver(() => {
      if (isPaneTransitioning()) {
        pendingAfterPane = true;
        return;
      }
      measure();
    });
    ro.observe(el);
    return () => {
      window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onPaneSettled);
      ro.disconnect();
    };
  }, [replySubject, chatIdentity, isOTPBot, accounts.length, isOfficialFeedbackTarget, replyToEmail]);

  const latestReplyToRef = useRef(replyToEmail);
  latestReplyToRef.current = replyToEmail;

  // 打开路由浮层且缺少有效收件人时，自动聚焦收件人输入框方便立即补填
  useEffect(() => {
    if (!routeMenuOpen) return;
    if (
      extractEmailAddresses(latestReplyToRef.current).length === 0 ||
      showRecipientEdit
    ) {
      const timer = window.setTimeout(() => {
        recipientInputRef.current?.focus();
      }, 20);
      return () => window.clearTimeout(timer);
    }
  }, [routeMenuOpen, showRecipientEdit]);

  const updateDraftText = (nextText: string) => {
    setReplyText(nextText);
    if (!IS_LITE_EDITION && !isOTPBot && chatIdentity) {
      const persistedSubject = userEditedSubjectRef.current ? replySubject : '';
      writeReplyDockDraft(
        chatIdentity,
        nextText,
        persistedSubject,
        replyFiles.length,
        persistedFeedbackVersion
      );
    }
  };

  const updateDraftSubject = (nextSubject: string) => {
    userEditedSubjectRef.current = true;
    setReplySubject(nextSubject);
    if (sendErr && nextSubject.trim()) {
      setSendErr('');
    }
    if (!IS_LITE_EDITION && !isOTPBot && chatIdentity) {
      writeReplyDockDraft(
        chatIdentity,
        replyText,
        nextSubject,
        replyFiles.length,
        persistedFeedbackVersion
      );
    }
  };

  const updateDraftFeedbackVersion = (
    nextVersion: FeedbackVersionSelection | null
  ) => {
    const customizedNext =
      nextVersion &&
      isFeedbackVersionCustomized(nextVersion, feedbackVersionState.detected)
        ? nextVersion
        : null;
    if (customizedNext) {
      feedbackVersionState.setSelection(customizedNext);
    } else {
      feedbackVersionState.resetToDetected();
    }
    if (!IS_LITE_EDITION && !isOTPBot && chatIdentity) {
      const persistedSubject = userEditedSubjectRef.current ? replySubject : '';
      writeReplyDockDraft(
        chatIdentity,
        replyText,
        persistedSubject,
        replyFiles.length,
        customizedNext ?? undefined
      );
    }
  };

  const latestReplyFilesRef = useRef<File[]>(replyFiles);
  latestReplyFilesRef.current = replyFiles;
  const latestReplyTextRef = useRef<string>(replyText);
  latestReplyTextRef.current = replyText;
  const latestFeedbackVersionRef = useRef<
    FeedbackVersionSelection | undefined
  >(persistedFeedbackVersion);
  latestFeedbackVersionRef.current = persistedFeedbackVersion;

  const applyReplyFilesUpdate = (updater: (prev: File[]) => File[]) => {
    setReplyFiles((prev) => {
      const next = updater(prev);
      latestReplyFilesRef.current = next;
      if (!IS_LITE_EDITION && !isOTPBot && chatIdentity) {
        const draftKey = getReplyDockDraftKey(chatIdentity);
        const persistedSubject = userEditedSubjectRef.current
          ? replySubject
          : '';
        writeReplyDockDraft(
          chatIdentity,
          replyText,
          persistedSubject,
          next.length,
          persistedFeedbackVersion
        );
        void defaultDraftAttachmentStore.saveFiles(draftKey, next);
      }
      return next;
    });
  };

  // 收件人切离官方反馈邮箱时自动移除诊断日志附件（会话切换由上方草稿恢复逻辑处理）
  const prevReplyChatIdentityRef = useRef(chatIdentity);
  useEffect(() => {
    const switched = prevReplyChatIdentityRef.current !== chatIdentity;
    prevReplyChatIdentityRef.current = chatIdentity;
    if (switched || isOfficialFeedbackTarget) return;
    if (!replyFiles.some(isDiagnosticLogFile)) return;
    applyReplyFilesUpdate((prev) =>
      prev.filter((f) => !isDiagnosticLogFile(f))
    );
  }, [chatIdentity, isOfficialFeedbackTarget, replyFiles]);

  const appendIncomingReplyFiles = (incoming: File[]) => {
    if (incoming.length === 0) return;
    const { accepted, rejected, reason } = validateOutgoingAttachmentAddition(
      latestReplyFilesRef.current,
      incoming,
      MAX_OUTGOING_ATTACHMENT_BYTES,
      { maxCount: MAX_OUTGOING_ATTACHMENT_COUNT }
    );
    if (accepted.length > 0) {
      applyReplyFilesUpdate((prev) => deduplicateAttachmentFiles(prev, accepted));
    }
    if (rejected.length > 0) {
      const first = rejected[0];
      if (reason === 'single_too_large') {
        setSendErr(
          tr(
            `附件「${first.name}」(${formatTGBytes(first.size)}) 超过 20 MB 限制`,
            `Attachment "${first.name}" (${formatTGBytes(first.size)}) exceeds the 20 MB limit`
          )
        );
      } else if (reason === 'too_many_files') {
        setSendErr(
          tr(
            `单封邮件最多附带 ${MAX_OUTGOING_ATTACHMENT_COUNT} 个附件，已跳过「${first.name}」`,
            `Up to ${MAX_OUTGOING_ATTACHMENT_COUNT} attachments per email; skipped "${first.name}"`
          )
        );
      } else {
        setSendErr(
          tr(
            `邮件附件总大小超过 20 MB 限制，已跳过「${first.name}」`,
            `Total attachments exceed 20 MB; skipped "${first.name}"`
          )
        );
      }
    } else if (sendErr) {
      setSendErr('');
    }
  };

  const applyQuickFeedbackTopic = (prefix: string) => {
    const nextSubject = applyOfficialFeedbackQuickTopicPrefix(
      replySubject,
      prefix
    );
    setIsNewTopicMode(true);
    userEditedSubjectRef.current = true;
    setReplySubject(nextSubject);
    if (sendErr) setSendErr('');
    if (chatIdentity) {
      writeReplyDockDraft(
        chatIdentity,
        replyText,
        nextSubject,
        replyFiles.length,
        persistedFeedbackVersion
      );
    }
    setTimeout(() => {
      const el = subjectInputRef.current;
      if (el) {
        el.focus();
        const len = nextSubject.length;
        el.setSelectionRange(len, len);
      }
    }, 20);
  };

  useEffect(() => {
    if (
      IS_LITE_EDITION ||
      isOTPBot ||
      !presetSubjectRequest ||
      presetSubjectRequest.nonce === lastAppliedPresetNonceRef.current
    ) {
      return;
    }
    lastAppliedPresetNonceRef.current = presetSubjectRequest.nonce;
    applyQuickFeedbackTopic(presetSubjectRequest.text);
  }, [
    presetSubjectRequest,
    isOTPBot,
    chatIdentity,
    replySubject,
    replyText,
    replyFiles.length,
    sendErr,
    persistedFeedbackVersion,
  ]);

  const canResumeThread =
    activeChat.kind === 'sender' &&
    Boolean(
      orderedMessages.some((m) => m.id > 0 && m.subject?.trim()) ||
        currentSenderThread?.last_subject?.trim()
    );

  const handleToggleNewTopic = () => {
    if (!isNewTopicMode) {
      onClearQuotedMsg(chatIdentity);
      setIsNewTopicMode(true);
      userEditedSubjectRef.current = false;
      setReplySubject('');
      setSendErr('');
      if (!IS_LITE_EDITION && !isOTPBot && chatIdentity) {
        writeReplyDockDraft(
          chatIdentity,
          replyText,
          '',
          replyFiles.length,
          persistedFeedbackVersion
        );
      }
      setTimeout(() => subjectInputRef.current?.focus(), 20);
      return;
    }

    setIsNewTopicMode(false);
    userEditedSubjectRef.current = false;
    setSendErr('');
    if (!IS_LITE_EDITION && !isOTPBot && chatIdentity) {
      writeReplyDockDraft(
        chatIdentity,
        replyText,
        '',
        replyFiles.length,
        persistedFeedbackVersion
      );
    }
    setTimeout(() => {
      if (canResumeThread) {
        replyInputRef.current?.focus();
      } else {
        subjectInputRef.current?.focus();
      }
    }, 20);
  };

  // 主动点击引用某条具体消息时，退出新话题模式，同步发件号、清除手改收件人（自动回退至 quotedMsg 的 Reply-To）；
  // 主题框默认保持为空，由 defaultContinuedSubject 作为占位与留空回退的 Re: 主题，方便直接改写新主题；
  // 切换会话恢复已保存的引用时仅保持回复模式，不覆盖草稿中用户已手改的主题。
  useEffect(() => {
    if (!quotedMsg) {
      return;
    }
    setIsNewTopicMode(false);
    if (
      quotedSelectionNonce !== undefined &&
      quotedSelectionNonce > 0 &&
      lastAppliedQuoteNonceRef.current !== quotedSelectionNonce
    ) {
      lastAppliedQuoteNonceRef.current = quotedSelectionNonce;
      userEditedReplyFromRef.current = false;
      setManualReplyTo(null);
      if (quotedMsg.account_id) {
        setReplyFromAccountId(quotedMsg.account_id);
      }
      userEditedSubjectRef.current = false;
      setReplySubject('');
      if (!IS_LITE_EDITION && !isOTPBot && chatIdentity) {
        writeReplyDockDraft(
          chatIdentity,
          latestReplyTextRef.current,
          '',
          latestReplyFilesRef.current.length,
          latestFeedbackVersionRef.current
        );
      }
      const nextSubj = formatReplySubject(quotedMsg.subject);
      if (nextSubj) {
        setSendErr('');
      } else {
        setTimeout(() => subjectInputRef.current?.focus(), 30);
      }
    }
  }, [quotedMsg, quotedSelectionNonce, chatIdentity, isOTPBot]);

  // 自动匹配最合理的发件邮箱账号（回复目标地址已由 resolvedAutoReplyTo 在渲染期同步派生，零跨会话首帧闪屏）
  useEffect(() => {
    if (IS_LITE_EDITION || isOTPBot) return;
    if (activeChat.kind === 'channel') {
      if (
        !userEditedReplyFromRef.current ||
        !accounts.some((a) => a.id === replyFromAccountId)
      ) {
        setReplyFromAccountId(activeChat.accountId);
      }
    } else if (activeChat.kind === 'sender') {
      const refMsg = quotedMsg || orderedMessages[orderedMessages.length - 1];
      const isFeedbackTarget = isOfficialFeedbackEmail(
        activeChat.senderAddress || activeChat.senderKey
      );
      const rawPreferredId =
        refMsg?.account_id || currentSenderThread?.last_account_id;
      const preferredId = isFeedbackTarget
        ? pickFeedbackSenderAccountId(accounts, rawPreferredId) || 0
        : rawPreferredId ||
          accounts.find((a) => a.enabled)?.id ||
          accounts[0]?.id ||
          0;
      if (
        !userEditedReplyFromRef.current ||
        replyFromAccountId === 0 ||
        !accounts.some((a) => a.id === replyFromAccountId)
      ) {
        setReplyFromAccountId(preferredId);
      }
    }
  }, [
    activeChat,
    isOTPBot,
    orderedMessages,
    currentSenderThread,
    accounts,
    quotedMsg,
    replyFromAccountId,
  ]);

  // 自适应调整回复框高度（1 ~ 5 行）
  useEffect(() => {
    const el = replyInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(116, Math.max(36, el.scrollHeight))}px`;
  }, [replyText, replyInputRef]);

  const handleSendReply = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const originIdentity = chatIdentity;
    if (
      IS_LITE_EDITION ||
      sendingReply ||
      sendingIdentitiesRef.current.has(originIdentity)
    ) {
      return;
    }
    const manualSubject = replySubject.trim();
    const cleanSubject = resolveReplyDockEffectiveSubject({
      manualSubject: replySubject,
      defaultContinuedSubject,
      isNewTopicMode,
    });
    if (!cleanSubject) {
      setSendErr(tr('请填写邮件主题', 'Please enter an email subject'));
      subjectInputRef.current?.focus();
      return;
    }
    if (!manualSubject && !replyText.trim() && replyFiles.length === 0) {
      setSendErr(
        tr(
          '请输入回复内容、添加附件或填写邮件主题',
          'Enter a reply, attach files, or type a subject'
        )
      );
      replyInputRef.current?.focus();
      return;
    }
    if (!replyFromAccountId) {
      setSendErr(tr('请选择发件邮箱账号', 'Please select a sender mailbox'));
      return;
    }
    if (extractEmailAddresses(replyToEmail).length === 0) {
      setRecipientEditChatKey(chatIdentity);
      setRouteMenuChatKey(chatIdentity);
      setSendErr(
        tr(
          '请填写有效的收件人邮箱地址',
          'Please enter a valid recipient email address'
        )
      );
      window.setTimeout(() => {
        recipientInputRef.current?.focus();
      }, 20);
      return;
    }

    triggerMicroFeedback(sendBtnRef.current, 'send');
    sendingIdentitiesRef.current.add(originIdentity);
    setSendingReply(true);
    setSendErr('');
    try {
      const carriedFiles = [...replyFiles];
      const atts: OutgoingAttachmentInput[] = [];
      if (carriedFiles.length > 0) {
        const { fileToOutgoingAttachment } = await import(
          '../TelegramComposeModal'
        );
        for (const f of carriedFiles) {
          atts.push(await fileToOutgoingAttachment(f));
        }
      }

      const matchedReplyToMsgId = resolveReplyDockReplyToMsgId({
        cleanSubject,
        anchorMsg: continuationAnchor,
        isNewTopicMode,
      });

      const senderOverride = resolveReplyDockSenderOverride({
        replyFromAccountId,
        userEditedReplyFrom: userEditedReplyFromRef.current,
        isNewTopicMode,
        quotedMsg,
        orderedMessages,
        accounts,
      });
      const effectiveAccountId =
        senderOverride.accountId || replyFromAccountId;

      const outgoing = isOfficialFeedbackTarget
        ? applyFeedbackVersionToOutgoing(
            cleanSubject,
            replyText,
            feedbackVersionState.selection,
            {
              isReply: Boolean(matchedReplyToMsgId),
              tr,
            }
          )
        : { subject: cleanSubject, body: replyText };

      const mailPayload = {
        account_id: effectiveAccountId,
        identity_id: senderOverride.identityId,
        from_email: senderOverride.fromEmail,
        from_name: senderOverride.fromName,
        reply_to: senderOverride.replyTo,
        to: replyToEmail.trim(),
        subject: outgoing.subject,
        text_body: outgoing.body,
        reply_to_msg_id: matchedReplyToMsgId || undefined,
        attachments: atts.length > 0 ? atts : undefined,
      };

      const snapshot: ComposeUndoSnapshot = {
        mode: matchedReplyToMsgId ? 'reply' : 'compose',
        accountId: effectiveAccountId,
        identityId: senderOverride.identityId || 0,
        fromEmail: senderOverride.fromEmail || '',
        fromName: senderOverride.fromName || '',
        replyTo: senderOverride.replyTo || '',
        to: replyToEmail.trim(),
        cc: '',
        bcc: '',
        subject: outgoing.subject,
        body: outgoing.body,
        files: carriedFiles,
        replyToMsgId: matchedReplyToMsgId || undefined,
      };

      const queued = onQueued
        ? await api.enqueueOutbox({
            ...mailPayload,
            undo_window_sec: isOfficialFeedbackTarget ? 0 : 5,
          })
        : null;
      const sent = !onQueued ? await api.sendTGMail(mailPayload) : null;

      // 发送/入队成功后立即清除原会话的未发草稿（含截图附件与引用目标），并自动续接当前最新会话主题支持连续追发
      replyLoadGenRef.current += 1;
      clearReplyDockDraft(originIdentity);
      onClearQuotedMsg(originIdentity);

      const stillInOriginChat =
        latestChatIdentityRef.current === originIdentity;
      if (stillInOriginChat) {
        setReplyText('');
        setReplyFiles([]);
        setIsNewTopicMode(false);
        userEditedSubjectRef.current = false;
        setReplySubject('');
      }
      if (onQueued && queued) {
        if (!isOfficialFeedbackTarget) {
          onQueued(queued, snapshot);
        }
      } else if (sent) {
        onSentMessage(sent, { stillInOriginChat });
      }
    } catch (err: unknown) {
      if (latestChatIdentityRef.current === originIdentity) {
        setSendErr(
          err instanceof Error
            ? err.message
            : tr('SMTP 发送失败', 'SMTP send failed')
        );
      }
    } finally {
      sendingIdentitiesRef.current.delete(originIdentity);
      if (latestChatIdentityRef.current === originIdentity) {
        setSendingReply(false);
      }
    }
  };

  if (isOTPBot || IS_LITE_EDITION) {
    return (
      <footer className="pointer-events-none tg-floating-dock-veil px-3 sm:px-6 pt-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] shrink-0">
        <div className="pointer-events-auto tg-dock-shrinkable-island px-4 py-2.5 rounded-[24px] tg-floating-island border border-black/[0.09] dark:border-white/[0.13] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 text-xs text-[#6e6e73] dark:text-tg-muted tabular-nums">
            {isOTPBot && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 text-[11px] font-semibold shrink-0">
                <KeyRound className="w-3 h-3" />
                <span>{tr('验证码聚合', 'OTP Feed')}</span>
              </span>
            )}
            <span className="truncate text-[11px] text-[#86868b] dark:text-tg-subtle">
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
                  onCopyTextWithKey(latestOTPMessage.otp_code, 'footer_otp')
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
                  onCopyTextWithKey(
                    latestVerifyMessage.verify_url!,
                    'footer_verify'
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-tg-accent hover:bg-tg-accent-hover text-white text-xs font-medium transition-colors cursor-pointer"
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

            {isOTPBot && onToggleInspector && (
              <button
                type="button"
                data-tg-inspector-toggle="1"
                onClick={onToggleInspector}
                title={tr(
                  '展开最小脱敏接码连接与调用审计 (Alt+I)',
                  'Open OTP Bot redacted API connect & audit log (Alt+I)'
                )}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                  inspectorOpen
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                    : 'bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.08] dark:hover:bg-white/[0.13] border-transparent text-[#3a3a3c] dark:text-tg-muted'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>{tr('接码连接与审计', 'Connect & Audit')}</span>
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
                    : 'bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.08] dark:hover:bg-white/[0.13] text-[#3a3a3c] dark:text-tg-muted'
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
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-xs font-medium cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>{tr('全部已读', 'Mark all read')}</span>
              </button>
            )}
          </div>
        </div>
      </footer>
    );
  }

  const canSend = canSubmitReplyDock({
    manualSubject: replySubject,
    defaultContinuedSubject,
    replyText,
    attachmentCount: replyFiles.length,
    isNewTopicMode,
    sending: sendingReply,
  });
  const hasFileDrag = (dt: React.DragEvent['dataTransfer']) =>
    Array.from(dt?.types || []).includes('Files');

  return (
    <form
      onSubmit={handleSendReply}
      onDragOver={(e) => {
        if (!hasFileDrag(e.dataTransfer)) return;
        e.preventDefault();
        if (!isDraggingFiles) setIsDraggingFiles(true);
      }}
      onDragLeave={(e) => {
        if (!hasFileDrag(e.dataTransfer)) return;
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setIsDraggingFiles(false);
        }
      }}
      onDrop={(e) => {
        if (!hasFileDrag(e.dataTransfer)) return;
        e.preventDefault();
        setIsDraggingFiles(false);
        const dropped = Array.from(e.dataTransfer.files || []);
        if (dropped.length > 0) {
          appendIncomingReplyFiles(dropped);
        }
      }}
      className="pointer-events-none tg-floating-dock-veil px-3 sm:px-6 pt-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] shrink-0 z-10"
    >
      {isOfficialFeedbackTarget && !IS_LITE_EDITION && (() => {
        const quickTopics = getOfficialFeedbackQuickTopics(tr);
        const activeTopicKey = detectOfficialFeedbackQuickTopicKey(replySubject);
        const topicIconMap: Record<FeedbackQuickTopicKey, React.ComponentType<{ className?: string }>> = {
          wish: Sparkles,
          bug: Bug,
          idea: Lightbulb,
          help: HelpCircle,
        };
        return (
          <div
            data-tg-feedback-quick-bar="1"
            className="pointer-events-auto tg-dock-shrinkable-island mb-2 flex items-center gap-1.5 flex-wrap px-2.5 py-1.5 rounded-[14px] bg-white/88 dark:bg-tg-dock-dark/86 backdrop-blur-md border border-black/[0.08] dark:border-white/[0.10] shadow-xs"
          >
            <span className="text-[10.5px] font-medium text-[#86868b] dark:text-tg-subtle pl-0.5 pr-1 select-none shrink-0">
              {tr('快捷主题', 'Quick topic')}
            </span>
            {quickTopics.map((item) => {
              const Icon = topicIconMap[item.key];
              const isActive = activeTopicKey === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => applyQuickFeedbackTopic(item.prefix)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] font-medium border transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-tg-accent/16 dark:bg-tg-accent/26 border-tg-accent/45 dark:border-tg-accent-soft/45 text-tg-accent-ink dark:text-tg-accent-soft'
                      : 'bg-black/[0.045] hover:bg-tg-accent/12 dark:bg-white/[0.07] dark:hover:bg-tg-accent/20 border-black/[0.06] dark:border-white/[0.09] text-[#3a3a3c] hover:text-tg-accent-ink dark:text-tg-text dark:hover:text-tg-accent-soft'
                  }`}
                >
                  <Icon className="w-3 h-3 opacity-85 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        );
      })()}

      <div
        className={`pointer-events-auto tg-dock-shrinkable-island relative rounded-[24px] tg-floating-island border ${
          isDraggingFiles
            ? 'border-dashed border-2 border-tg-accent ring-2 ring-tg-accent/20'
            : 'border-black/[0.10] dark:border-white/[0.14] focus-within:border-tg-accent/50 dark:focus-within:border-tg-accent-soft/55'
        }`}
      >
        {/* 必填主题行 + 零增高折叠路由胶囊（发/收件与反馈版本收纳进上弹浮层）+ 独立写信窗入口 */}
        {(() => {
          const selectedAcc =
            accounts.find((a) => a.id === replyFromAccountId) || accounts[0];
          const hasCustomRecipient = Boolean(
            (manualReplyTo && manualReplyTo.identity === chatIdentity) ||
              (activeChat.kind === 'sender' &&
                Boolean(activeChat.senderAddress) &&
                Boolean(replyToEmail.trim()) &&
                replyToEmail.trim().toLowerCase() !==
                  activeChat.senderAddress.trim().toLowerCase())
          );
          const feedbackCompactLabel = isOfficialFeedbackTarget
            ? formatFeedbackVersionCompactLabel(
                feedbackVersionState.selection,
                tr
              )
            : '';
          const routeBadge = resolveReplyDockRouteBadge({
            senderEmail: selectedAcc?.email,
            senderCompactLabel: formatAccountCompactLabel(selectedAcc, accounts),
            recipientEmail: replyToEmail,
            accountCount: accounts.length,
            isChannelChat: activeChat.kind === 'channel',
            isOfficialFeedback: isOfficialFeedbackTarget,
            isFeedbackCustomized: feedbackVersionState.isCustomized,
            feedbackVersionLabel: feedbackCompactLabel,
            showRecipientEdit,
            hasCustomRecipient,
          });
          const hasManualRecipientOverride = Boolean(
            manualReplyTo &&
              manualReplyTo.identity === chatIdentity &&
              resolvedAutoReplyTo &&
              manualReplyTo.value.trim().toLowerCase() !==
                resolvedAutoReplyTo.trim().toLowerCase()
          );
          const routeTooltipParts: string[] = [];
          if (selectedAcc?.email) {
            routeTooltipParts.push(
              tr(`发件: ${selectedAcc.email}`, `From: ${selectedAcc.email}`)
            );
          }
          routeTooltipParts.push(
            replyToEmail.trim()
              ? tr(`收件: ${replyToEmail.trim()}`, `To: ${replyToEmail.trim()}`)
              : tr('收件: 待填写', 'To: required')
          );
          if (isOfficialFeedbackTarget) {
            routeTooltipParts.push(
              tr(
                `版本: ${formatFeedbackVersionSummary(feedbackVersionState.selection, tr)}`,
                `Version: ${formatFeedbackVersionSummary(feedbackVersionState.selection, tr)}`
              )
            );
          }
          const routeTooltip = routeTooltipParts.join(' · ');
          const hasValidRecipient =
            extractEmailAddresses(replyToEmail).length > 0;

          return (
            <div className="px-3.5 py-2 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center gap-2 min-w-0">
              <input
                ref={subjectInputRef}
                type="text"
                value={replySubject}
                title={
                  replySubject.trim()
                    ? replySubject
                    : !isNewTopicMode && defaultContinuedSubject
                    ? tr(
                        `留空将自动使用「${defaultContinuedSubject}」回复；直接输入即可改写主题`,
                        `Leave blank to auto-use "${defaultContinuedSubject}"; type to override`
                      )
                    : undefined
                }
                onFocus={() => setSubjectFocused(true)}
                onBlur={() => setSubjectFocused(false)}
                onChange={(e) => updateDraftSubject(e.target.value)}
                onPaste={(e) => {
                  const { files: pasted, shouldPreventDefault } =
                    resolveClipboardFilePaste(e.clipboardData, {
                      isBodyArea: false,
                    });
                  if (pasted.length === 0) return;
                  if (shouldPreventDefault) {
                    e.preventDefault();
                  }
                  appendIncomingReplyFiles(pasted);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void handleSendReply();
                    return;
                  }
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    replyInputRef.current?.focus();
                  }
                }}
                placeholder={
                  isNewTopicMode
                    ? tr(
                        '新话题邮件主题（必填）',
                        'New topic subject (required)'
                      )
                    : defaultContinuedSubject
                    ? tr(
                        `留空自动使用：${defaultContinuedSubject}`,
                        `Default: ${defaultContinuedSubject}`
                      )
                    : tr('邮件主题（必填）', 'Subject (required)')
                }
                aria-label={
                  isNewTopicMode
                    ? tr(
                        '新话题邮件主题（必填）',
                        'New topic subject (required)'
                      )
                    : defaultContinuedSubject
                    ? tr(
                        `邮件主题（留空自动使用 ${defaultContinuedSubject}）`,
                        `Subject (defaults to ${defaultContinuedSubject})`
                      )
                    : tr('邮件主题（必填）', 'Subject (required)')
                }
                style={
                  !subjectFocused && subjectOverflow
                    ? {
                        WebkitMaskImage:
                          'linear-gradient(to right, #000 calc(100% - 22px), transparent 100%)',
                        maskImage:
                          'linear-gradient(to right, #000 calc(100% - 22px), transparent 100%)',
                      }
                    : undefined
                }
                className="flex-1 min-w-0 py-0.5 bg-transparent text-[13px] font-medium text-[#1d1d1f] dark:text-tg-text placeholder:font-normal placeholder:text-[#8e8e93] outline-none"
              />

              {(routeBadge.visible ||
                Boolean(onOpenComposeWithDraft) ||
                isOfficialFeedbackTarget) && (
                <div className="flex items-center gap-1.5 shrink-0">
                  {isOfficialFeedbackTarget && (
                    <FeedbackDiagnosticControl
                      key={chatIdentity}
                      attached={replyFiles.some(isDiagnosticLogFile)}
                      onAttachFile={(diagFile) => {
                        const baseFiles = latestReplyFilesRef.current.filter(
                          (f) => !isDiagnosticLogFile(f)
                        );
                        const { accepted, reason } =
                          validateOutgoingAttachmentAddition(
                            baseFiles,
                            [diagFile],
                            MAX_OUTGOING_ATTACHMENT_BYTES,
                            { maxCount: MAX_OUTGOING_ATTACHMENT_COUNT }
                          );
                        if (accepted.length === 0) {
                          setSendErr(
                            reason === 'too_many_files'
                              ? tr(
                                  `单封邮件最多添加 ${MAX_OUTGOING_ATTACHMENT_COUNT} 个附件，请先移除部分附件后再附带诊断日志`,
                                  `Up to ${MAX_OUTGOING_ATTACHMENT_COUNT} attachments allowed; remove one before attaching diagnostic logs`
                                )
                              : tr(
                                  '邮件附件总大小超过 20 MB 限制，无法附带诊断日志',
                                  'Total attachments exceed 20 MB; cannot attach diagnostic logs'
                                )
                          );
                          return;
                        }
                        if (sendErr) setSendErr('');
                        applyReplyFilesUpdate((prev) => [
                          ...prev.filter((f) => !isDiagnosticLogFile(f)),
                          accepted[0],
                        ]);
                      }}
                      onDetachFile={() =>
                        applyReplyFilesUpdate((prev) =>
                          prev.filter((f) => !isDiagnosticLogFile(f))
                        )
                      }
                      size="xs"
                    />
                  )}
                  {routeBadge.visible && (
                    <div ref={routeMenuWrapRef} className="relative">
                      <button
                        type="button"
                        data-reply-route-trigger="1"
                        onClick={() =>
                          setRouteMenuChatKey((prev) =>
                            prev === chatIdentity ? null : chatIdentity
                          )
                        }
                        title={routeTooltip}
                        aria-label={tr(
                          '发件与收件设置',
                          'Sender & recipient settings'
                        )}
                        aria-haspopup="dialog"
                        aria-expanded={routeMenuOpen}
                        className={`inline-flex items-center gap-1.5 max-w-[196px] min-w-0 overflow-hidden px-2.5 py-0.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer select-none ${
                          routeBadge.needsAttention
                            ? 'bg-amber-500/14 hover:bg-amber-500/20 text-amber-700 dark:bg-amber-500/20 dark:hover:bg-amber-500/28 dark:text-amber-300 border border-amber-500/35'
                            : routeMenuOpen || routeBadge.hasCustomIndicator
                            ? 'bg-tg-accent/14 hover:bg-tg-accent/20 text-tg-accent-ink dark:bg-tg-accent/24 dark:hover:bg-tg-accent/32 dark:text-sky-200 border border-tg-accent/30'
                            : 'bg-black/[0.045] hover:bg-black/[0.08] text-[#3a3a3c] dark:bg-white/[0.075] dark:hover:bg-white/[0.12] dark:text-[#d8d8de] border border-transparent'
                        }`}
                      >
                        {routeBadge.needsAttention ? (
                          <AlertCircle className="w-3 h-3 shrink-0" />
                        ) : selectedAcc ? (
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${getProviderDotColor(
                              selectedAcc.provider
                            )}`}
                          />
                        ) : null}
                        {routeBadge.needsAttention ? (
                          <span className="truncate">{tr('填收件人', 'Add To')}</span>
                        ) : (
                          <CompactAccountLabelText
                            label={
                              routeBadge.compactLabel ||
                              selectedAcc?.email ||
                              tr('发/收件', 'Route')
                            }
                          />
                        )}
                        <ChevronDown
                          className={`w-3 h-3 shrink-0 opacity-75 transition-transform duration-150 ${
                            routeMenuOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>

                      {routeMenuOpen && (
                        <div
                          role="dialog"
                          data-reply-route-popover="1"
                          aria-label={tr(
                            '发件与收件设置',
                            'Sender & recipient settings'
                          )}
                          className="absolute right-0 bottom-full mb-2 z-40 w-[308px] max-w-[calc(100vw-2rem)] p-2.5 rounded-2xl tg-mac-menu tg-pop-in space-y-2.5 text-left"
                        >
                          {/* 发件邮箱 */}
                          <div className="space-y-1">
                            <div className="px-1 text-[10.5px] font-medium text-[#86868b] dark:text-tg-subtle">
                              {tr('发件邮箱', 'From')}
                            </div>
                            {accounts.length > 1 ? (
                              <div
                                role="listbox"
                                aria-label={tr(
                                  '发件邮箱列表',
                                  'Sender mailbox list'
                                )}
                                className="max-h-40 overflow-y-auto overscroll-contain space-y-0.5"
                              >
                                {accounts.map((a) => {
                                  const isSelected = a.id === selectedAcc?.id;
                                  const hasDistinctName = Boolean(
                                    a.display_name &&
                                      a.display_name.trim() &&
                                      a.display_name.trim().toLowerCase() !==
                                        a.email.trim().toLowerCase()
                                  );
                                  return (
                                    <button
                                      key={a.id}
                                      type="button"
                                      role="option"
                                      aria-selected={isSelected}
                                      onClick={() => {
                                        userEditedReplyFromRef.current = true;
                                        setReplyFromAccountId(a.id);
                                      }}
                                      className={`w-full px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                                        isSelected
                                          ? 'bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/22 dark:text-white'
                                          : 'text-[#1d1d1f] hover:bg-black/[0.05] dark:text-[#e5e5ea] dark:hover:bg-white/[0.08]'
                                      }`}
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span
                                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${getProviderDotColor(
                                            a.provider
                                          )}`}
                                        />
                                        <div className="flex flex-col min-w-0">
                                          <span className="text-[12px] font-medium truncate leading-snug">
                                            {a.email}
                                          </span>
                                          {hasDistinctName && (
                                            <span
                                              className={`text-[10.5px] truncate leading-tight ${
                                                isSelected
                                                  ? 'text-tg-accent/80 dark:text-sky-300/90'
                                                  : 'text-[#8e8e93] dark:text-tg-muted'
                                              }`}
                                            >
                                              {a.display_name}
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                      {isSelected && (
                                        <Check className="w-3.5 h-3.5 shrink-0 text-tg-accent dark:text-tg-accent-soft" />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <div className="px-2.5 py-1.5 rounded-xl bg-black/[0.035] dark:bg-white/[0.05] flex items-center gap-2 text-[12px] text-[#1d1d1f] dark:text-[#e5e5ea]">
                                {selectedAcc && (
                                  <span
                                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${getProviderDotColor(
                                      selectedAcc.provider
                                    )}`}
                                  />
                                )}
                                <span className="truncate">
                                  {selectedAcc?.email ||
                                    tr('未选择发件箱', 'No sender')}
                                </span>
                              </div>
                            )}
                          </div>

                          {/* 收件人邮箱 */}
                          <div className="space-y-1 pt-2 border-t border-black/[0.06] dark:border-white/[0.08]">
                            <div className="px-1 flex items-center justify-between gap-2">
                              <span className="text-[10.5px] font-medium text-[#86868b] dark:text-tg-subtle">
                                {tr('收件人', 'To')}
                              </span>
                              {hasManualRecipientOverride && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setManualReplyTo(null);
                                    setRecipientEditChatKey(null);
                                    if (sendErr) setSendErr('');
                                  }}
                                  title={tr(
                                    `还原默认收件人 (${resolvedAutoReplyTo})`,
                                    `Reset to default (${resolvedAutoReplyTo})`
                                  )}
                                  className="inline-flex items-center gap-1 text-[10.5px] text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white transition-colors cursor-pointer"
                                >
                                  <RotateCcw className="w-2.5 h-2.5" />
                                  <span>{tr('默认', 'Reset')}</span>
                                </button>
                              )}
                            </div>
                            <input
                              ref={recipientInputRef}
                              type="text"
                              inputMode="email"
                              value={replyToEmail}
                              onChange={(e) => {
                                const val = e.target.value;
                                setManualReplyTo({
                                  identity: chatIdentity,
                                  value: val,
                                });
                                if (
                                  extractEmailAddresses(val).length > 0 &&
                                  sendErr
                                ) {
                                  setSendErr('');
                                }
                              }}
                              onKeyDown={(e) => {
                                if (
                                  e.nativeEvent.isComposing ||
                                  e.keyCode === 229
                                ) {
                                  return;
                                }
                                if (
                                  (e.metaKey || e.ctrlKey) &&
                                  e.key === 'Enter'
                                ) {
                                  e.preventDefault();
                                  setRouteMenuChatKey(null);
                                  void handleSendReply();
                                  return;
                                }
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  setRouteMenuChatKey(null);
                                  replyInputRef.current?.focus();
                                }
                              }}
                              placeholder={tr(
                                '输入收件人邮箱...',
                                'Enter recipient email...'
                              )}
                              aria-label={tr('收件人邮箱', 'Recipient email')}
                              className={`w-full px-2.5 py-1.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.07] border text-[12px] text-[#1d1d1f] dark:text-tg-text placeholder:text-[#8e8e93] outline-none transition-colors ${
                                !hasValidRecipient
                                  ? 'border-amber-500/60 focus:border-amber-500'
                                  : 'border-black/[0.08] dark:border-white/[0.11] focus:border-tg-accent'
                              }`}
                            />
                          </div>

                          {/* 官方反馈版本选择器（仅发给官方反馈邮箱时出现） */}
                          {isOfficialFeedbackTarget && (
                            <div className="pt-2 border-t border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2">
                              <span className="px-1 text-[10.5px] font-medium text-[#86868b] dark:text-tg-subtle">
                                {tr('反馈版本', 'Version')}
                              </span>
                              <FeedbackVersionPicker
                                key={chatIdentity}
                                selection={feedbackVersionState.selection}
                                detected={feedbackVersionState.detected}
                                versionOptions={
                                  feedbackVersionState.versionOptions
                                }
                                onChange={(next) =>
                                  updateDraftFeedbackVersion(next)
                                }
                                onReset={() => updateDraftFeedbackVersion(null)}
                                placement="top"
                                align="right"
                                size="xs"
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {onOpenComposeWithDraft && (
                    <button
                      type="button"
                      onClick={() => {
                        const carriedFiles =
                          replyFiles.length > 0 ? [...replyFiles] : [];
                        if (carriedFiles.length > 0) {
                          replyLoadGenRef.current += 1;
                          setReplyFiles([]);
                          if (chatIdentity) {
                            const persistedSubject = userEditedSubjectRef.current
                              ? replySubject
                              : '';
                            writeReplyDockDraft(
                              chatIdentity,
                              replyText,
                              persistedSubject,
                              0,
                              persistedFeedbackVersion
                            );
                            void defaultDraftAttachmentStore.removeFiles(
                              getReplyDockDraftKey(chatIdentity)
                            );
                          }
                        }
                        const senderOverride = resolveReplyDockSenderOverride({
                          replyFromAccountId,
                          userEditedReplyFrom: userEditedReplyFromRef.current,
                          isNewTopicMode,
                          quotedMsg,
                          orderedMessages,
                          accounts,
                        });
                        const composeOptions: {
                          feedbackVersion?: FeedbackVersionSelection;
                          fallbackSubject?: string;
                          replyToMsgId?: number;
                          defaultIdentityId?: number;
                          defaultFromEmail?: string;
                          defaultFromName?: string;
                          defaultReplyTo?: string;
                        } = {};
                        if (senderOverride.identityId) {
                          composeOptions.defaultIdentityId =
                            senderOverride.identityId;
                        }
                        if (senderOverride.fromEmail) {
                          composeOptions.defaultFromEmail =
                            senderOverride.fromEmail;
                        }
                        if (senderOverride.fromName) {
                          composeOptions.defaultFromName =
                            senderOverride.fromName;
                        }
                        if (senderOverride.replyTo) {
                          composeOptions.defaultReplyTo =
                            senderOverride.replyTo;
                        }
                        if (isOfficialFeedbackTarget) {
                          composeOptions.feedbackVersion =
                            feedbackVersionState.selection;
                        }
                        if (
                          !replySubject.trim() &&
                          !isNewTopicMode &&
                          defaultContinuedSubject
                        ) {
                          composeOptions.fallbackSubject =
                            defaultContinuedSubject;
                          if (continuationAnchor?.id) {
                            composeOptions.replyToMsgId = continuationAnchor.id;
                          }
                        }
                        onOpenComposeWithDraft(
                          replyToEmail,
                          senderOverride.accountId || replyFromAccountId,
                          replyText,
                          replySubject,
                          carriedFiles,
                          Object.keys(composeOptions).length > 0
                            ? composeOptions
                            : undefined
                        );
                      }}
                      title={tr(
                        '在窗口中打开完整写信器',
                        'Open in compose window'
                      )}
                      className="p-1 rounded-full text-[#8e8e93] hover:text-[#1d1d1f] hover:bg-black/[0.05] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {/* 按需微信风格引用条：常驻 .classic-fold-grid 配合 useRetainedValue 平滑呼吸伸缩，含 36px 小巧清晰引用图片/视频缩略图 */}
        {(() => {
          const showQuotedBar = Boolean(quotedMsg && quotedPreview);
          const activeQuotedMsg = quotedMsg || retainedQuotedMsg;
          const activeQuotedPreview = quotedPreview || retainedQuotedPreview;
          return (
            <div
              className="classic-fold-grid"
              data-open={showQuotedBar ? 'true' : 'false'}
              aria-hidden={!showQuotedBar || undefined}
              inert={!showQuotedBar || undefined}
            >
              <div className="classic-fold-clip">
                {activeQuotedMsg &&
                  activeQuotedPreview &&
                  (() => {
                    const firstMedia = activeQuotedPreview.inlineMedia[0] || null;
                    const isFirstMediaVideo = firstMedia
                      ? getAttachmentPreviewKind(firstMedia) === 'video'
                      : false;
                    const imgCount = activeQuotedPreview.inlineImages.length;
                    const vidCount = activeQuotedPreview.inlineVideos.length;
                    const fallbackSummary =
                      activeQuotedPreview.summaryText ||
                      (imgCount > 0 && vidCount > 0
                        ? tr(
                            `[${imgCount} 张图片 · ${vidCount} 个视频]`,
                            `[${imgCount} images · ${vidCount} videos]`
                          )
                        : imgCount > 1
                        ? tr(`[${imgCount} 张图片]`, `[${imgCount} images]`)
                        : imgCount === 1
                        ? tr('[图片]', '[Image]')
                        : vidCount > 1
                        ? tr(`[${vidCount} 个视频]`, `[${vidCount} videos]`)
                        : vidCount === 1
                        ? tr('[视频]', '[Video]')
                        : tr('（无内容）', '(No content)'));
                    const senderName =
                      activeQuotedPreview.senderLabel ||
                      tr('该邮件', 'This message');
                    return (
                      <div
                        data-reply-quoted-bar={showQuotedBar ? '1' : undefined}
                        className="mx-3 mt-1.5 px-2.5 py-1.5 rounded-[10px] bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.06] dark:border-white/[0.08] flex items-center gap-2 min-w-0"
                      >
                        <span className="w-[2.5px] self-stretch min-h-[26px] rounded-full bg-tg-accent/75 shrink-0" />
                        <button
                          type="button"
                          onClick={() => {
                            if (onJumpToMessage) {
                              onJumpToMessage(activeQuotedMsg.id);
                              return;
                            }
                            document
                              .getElementById(`tg-msg-${activeQuotedMsg.id}`)
                              ?.scrollIntoView({
                                behavior: 'smooth',
                                block: 'center',
                              });
                          }}
                          title={tr(
                            '点击定位到被引用的邮件',
                            'Jump to quoted email'
                          )}
                          className="flex-1 min-w-0 text-left cursor-pointer group/qbar"
                        >
                          <div className="text-[11px] font-semibold text-tg-accent-ink dark:text-tg-accent-soft truncate leading-tight">
                            {tr(
                              `引用 · ${senderName}`,
                              `Replying to ${senderName}`
                            )}
                          </div>
                          <div className="text-[11.5px] text-[#55555a] dark:text-[#b5b5bc] group-hover/qbar:text-[#1d1d1f] dark:group-hover/qbar:text-white truncate leading-snug mt-0.5 transition-colors">
                            {fallbackSummary}
                          </div>
                        </button>

                        {firstMedia && (
                          <button
                            type="button"
                            onClick={() =>
                              onPreviewQuotedAttachment?.(
                                activeQuotedMsg.id,
                                firstMedia
                              )
                            }
                            title={
                              onPreviewQuotedAttachment
                                ? isFirstMediaVideo
                                  ? tr(
                                      `点击播放引用视频（${firstMedia.filename}）`,
                                      `Click to play quoted video (${firstMedia.filename})`
                                    )
                                  : tr(
                                      `点击查看引用图片（${firstMedia.filename}）`,
                                      `Click to view quoted image (${firstMedia.filename})`
                                    )
                                : firstMedia.filename
                            }
                            className={`${
                              isFirstMediaVideo ? 'group/attvid' : ''
                            } relative shrink-0 h-[36px] ${
                              isFirstMediaVideo
                                ? 'w-[54px]'
                                : 'min-w-[36px] max-w-[68px]'
                            } rounded-[6px] overflow-hidden border border-black/[0.09] dark:border-white/[0.14] bg-black/[0.04] dark:bg-white/[0.07] flex items-center justify-center ${
                              onPreviewQuotedAttachment
                                ? isFirstMediaVideo
                                  ? 'cursor-pointer hover:border-tg-accent/70 transition-colors'
                                  : 'cursor-zoom-in hover:border-tg-accent/70 transition-colors'
                                : 'cursor-default'
                            }`}
                          >
                            {isFirstMediaVideo ? (
                              <VideoThumbnailPreview
                                src={api.getAttachmentUrl(
                                  activeQuotedMsg.id,
                                  firstMedia.id,
                                  true
                                )}
                                variant="quote"
                                onError={() =>
                                  setFailedQuotedImageIds((prev) =>
                                    prev[firstMedia.id]
                                      ? prev
                                      : { ...prev, [firstMedia.id]: true }
                                  )
                                }
                              />
                            ) : (
                              <img
                                src={api.getAttachmentUrl(
                                  activeQuotedMsg.id,
                                  firstMedia.id,
                                  true
                                )}
                                alt={firstMedia.filename}
                                loading="lazy"
                                decoding="async"
                                onError={() =>
                                  setFailedQuotedImageIds((prev) =>
                                    prev[firstMedia.id]
                                      ? prev
                                      : { ...prev, [firstMedia.id]: true }
                                  )
                                }
                                className="block max-h-full max-w-full w-auto h-auto object-contain"
                              />
                            )}
                            {activeQuotedPreview.extraMediaCount > 0 && (
                              <span className="pointer-events-none absolute bottom-0 right-0 px-1 py-[1px] rounded-tl-[4px] bg-black/75 text-white text-[9px] font-semibold leading-none tabular-nums">
                                +{activeQuotedPreview.extraMediaCount}
                              </span>
                            )}
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => onClearQuotedMsg(chatIdentity)}
                          title={tr('取消引用', 'Clear quote')}
                          aria-label={tr('取消引用', 'Clear quote')}
                          className="p-1 rounded-full text-[#8e8e93] hover:text-[#1d1d1f] hover:bg-black/[0.06] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.10] shrink-0 transition-colors cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })()}
              </div>
            </div>
          );
        })()}

        <ComposeAttachmentStrip
          files={replyFiles}
          variant="dock"
          onRemoveFile={(idx) =>
            applyReplyFilesUpdate((prev) => prev.filter((_, i) => i !== idx))
          }
        />

        {sendErr && (
          <div className="px-3.5 pt-1.5 text-[11px] text-rose-600 dark:text-rose-400">
            {sendErr}
          </div>
        )}

        {/* 主输入行（支持 ⌘V 直接粘贴截图与按会话自动保存草稿） */}
        <div className="px-3 py-2 flex items-end gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              const picked = Array.from(e.target.files || []);
              if (picked.length > 0) {
                appendIncomingReplyFiles(picked);
              }
              e.target.value = '';
            }}
          />

          <textarea
            ref={replyInputRef}
            rows={1}
            data-privacy="content"
            value={replyText}
            onChange={(e) => updateDraftText(e.target.value)}
            onPaste={(e) => {
              const { files: pasted, shouldPreventDefault } =
                resolveClipboardFilePaste(e.clipboardData, {
                  isBodyArea: true,
                });
              if (pasted.length === 0) return;
              if (shouldPreventDefault) {
                e.preventDefault();
              }
              appendIncomingReplyFiles(pasted);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSendReply();
              }
            }}
            placeholder={tr(
              '邮件正文（可选，支持 ⌘V 粘贴截图/视频/文件）',
              'Message body (optional, ⌘V to paste screenshots, videos or files)'
            )}
            className="flex-1 max-h-28 py-1.5 px-1 bg-transparent text-[13.5px] text-[#1d1d1f] dark:text-tg-text placeholder:text-[#8e8e93] outline-none resize-none leading-relaxed"
          />

          <button
            type="button"
            onClick={handleToggleNewTopic}
            title={
              isNewTopicMode
                ? canResumeThread
                  ? tr(
                      '新话题模式（点击切回续接当前会话）',
                      'New topic mode (click to resume current thread)'
                    )
                  : tr('新话题模式（点击退出）', 'New topic mode (click to exit)')
                : tr('另起新话题邮件', 'Start a new email topic')
            }
            aria-label={
              isNewTopicMode
                ? canResumeThread
                  ? tr('切回续接当前会话', 'Resume current thread')
                  : tr('退出新话题模式', 'Exit new topic mode')
                : tr('另起新话题邮件', 'Start a new email topic')
            }
            aria-pressed={isNewTopicMode}
            className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
              isNewTopicMode
                ? 'bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft'
                : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white'
            }`}
          >
            <SquarePen className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title={tr('添加附件或粘贴截图/视频/文件', 'Add attachment or paste screenshots, videos & files')}
            aria-label={tr('添加附件', 'Add attachment')}
            className="w-8 h-8 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white flex items-center justify-center transition-colors shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>

          <button
            ref={sendBtnRef}
            type="submit"
            disabled={!canSend}
            title={tr(
              `发送给 ${headerTitle} (⌘+Enter)`,
              `Send to ${headerTitle} (⌘+Enter)`
            )}
            aria-label={tr('发送', 'Send')}
            className={`mh-pressable w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-all cursor-pointer ${
              canSend
                ? 'bg-tg-accent hover:bg-tg-accent-hover text-white shadow-xs'
                : 'bg-black/[0.06] dark:bg-white/[0.08] text-[#8e8e93] dark:text-tg-faint cursor-default'
            }`}
          >
            {sendingReply ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <ArrowUp className="w-4 h-4 stroke-[2.5]" />
            )}
          </button>
        </div>
      </div>
    </form>
  );
};
