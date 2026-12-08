import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Copy,
  ExternalLink,
  KeyRound,
  Link2,
  Loader2,
  Paperclip,
  Plus,
  Reply,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  api,
  type Account,
  type ChatBubbleMessage,
  type MessageSummary,
  type OutgoingAttachmentInput,
  type SenderThread,
  type TGPrefAction,
} from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import {
  deduplicateAttachmentFiles,
  defaultDraftAttachmentStore,
} from '../../utils/composeDraftStore';
import {
  extractEmailAddresses,
  resolveInboundReplyAddress,
  resolveReplyDockTargetEmail,
} from '../../utils/mailReply';
import type { ActiveChatTarget } from '../TelegramChatList';

interface StoredReplyDockDraft {
  text: string;
  subject?: string;
  attachmentCount?: number;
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
        (parsed.attachmentCount ?? 0) > 0)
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
  attachmentCount = 0
): void {
  if (!identity) return;
  const key = getReplyDockDraftKey(identity);
  try {
    if (!text.trim() && !subject.trim() && attachmentCount <= 0) {
      sessionStorage.removeItem(key);
      localStorage.removeItem(key);
    } else {
      const serialized = JSON.stringify({
        text,
        subject,
        attachmentCount,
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

function extractPastedImages(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData || !clipboardData.items) return [];
  const out: File[] = [];
  const now = new Date();
  const stamp = `${String(now.getHours()).padStart(2, '0')}${String(
    now.getMinutes()
  ).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;

  for (let i = 0; i < clipboardData.items.length; i++) {
    const item = clipboardData.items[i];
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const blob = item.getAsFile();
      if (!blob) continue;
      const ext =
        (blob.type.split('/')[1] || 'png')
          .toLowerCase()
          .replace('jpeg', 'jpg')
          .replace(/[^a-z0-9]/g, '') || 'png';
      const suffix = out.length > 0 ? `-${out.length + 1}` : '';
      out.push(
        new File([blob], `screenshot-${stamp}${suffix}.${ext}`, {
          type: blob.type || 'image/png',
          lastModified: Date.now(),
        })
      );
    }
  }
  return out;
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
  replyInputRef: React.RefObject<HTMLTextAreaElement | null>;
  inspectorOpen?: boolean;
  onToggleInspector?: () => void;
  onClearQuotedMsg: () => void;
  onCopyTextWithKey: (val: string, key: string | number) => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  onMarkChatAllRead: () => void;
  onOpenComposeWithDraft?: (
    presetTo?: string,
    defaultAccountId?: number,
    draftBody?: string,
    draftSubject?: string,
    draftFiles?: File[]
  ) => void;
  onSentMessage: (
    sent: MessageSummary,
    context?: { stillInOriginChat?: boolean }
  ) => void;
  onScrollToBottom: (smooth?: boolean) => void;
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
  replyInputRef,
  inspectorOpen,
  onToggleInspector,
  onClearQuotedMsg,
  onCopyTextWithKey,
  onPrefAction,
  onMarkChatAllRead,
  onOpenComposeWithDraft,
  onSentMessage,
  onScrollToBottom,
}) => {
  const { tr } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [replyFromAccountId, setReplyFromAccountId] = useState<number>(0);
  const [replyToEmail, setReplyToEmail] = useState<string>('');
  const [replySubject, setReplySubject] = useState<string>('');
  const [showSubjectInput, setShowSubjectInput] = useState(false);
  const [showRecipientEdit, setShowRecipientEdit] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [replyFiles, setReplyFiles] = useState<File[]>([]);
  const [sendingReply, setSendingReply] = useState(false);
  const [sendErr, setSendErr] = useState('');
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const userEditedReplyFromRef = useRef(false);
  const userEditedReplyToRef = useRef(false);
  const replyLoadGenRef = useRef(0);
  const latestChatIdentityRef = useRef(chatIdentity);
  latestChatIdentityRef.current = chatIdentity;

  // 跨会话切换时自动恢复目标会话未发出的回信草稿（含粘贴截图与附件）
  useEffect(() => {
    const myGen = ++replyLoadGenRef.current;
    setShowRecipientEdit(false);
    setSendErr('');
    setSendingReply(false);
    setIsDraggingFiles(false);
    userEditedReplyFromRef.current = false;
    userEditedReplyToRef.current = false;

    if (!IS_LITE_EDITION && !isOTPBot && chatIdentity) {
      const targetIdentity = chatIdentity;
      const draftKey = getReplyDockDraftKey(targetIdentity);
      const cachedFiles =
        defaultDraftAttachmentStore.getMemoryFiles(draftKey) || [];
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
            if (restored.length > 0) {
              setReplyFiles((prev) =>
                prev.length > 0
                  ? deduplicateAttachmentFiles(restored, prev)
                  : restored
              );
            }
          })
          .catch(() => undefined);
      }

      if (saved) {
        setReplyText(saved.text || '');
        setReplySubject(saved.subject || '');
        setShowSubjectInput(Boolean(saved.subject?.trim()));
        return;
      }
    } else {
      setReplyFiles([]);
    }
    setReplyText('');
    setReplySubject('');
    setShowSubjectInput(false);
  }, [chatIdentity, isOTPBot]);

  const updateDraftText = (nextText: string) => {
    setReplyText(nextText);
    if (!IS_LITE_EDITION && !isOTPBot && chatIdentity) {
      writeReplyDockDraft(
        chatIdentity,
        nextText,
        replySubject,
        replyFiles.length
      );
    }
  };

  const updateDraftSubject = (nextSubject: string) => {
    setReplySubject(nextSubject);
    if (!IS_LITE_EDITION && !isOTPBot && chatIdentity) {
      writeReplyDockDraft(
        chatIdentity,
        replyText,
        nextSubject,
        replyFiles.length
      );
    }
  };

  const applyReplyFilesUpdate = (updater: (prev: File[]) => File[]) => {
    setReplyFiles((prev) => {
      const next = updater(prev);
      if (!IS_LITE_EDITION && !isOTPBot && chatIdentity) {
        const draftKey = getReplyDockDraftKey(chatIdentity);
        writeReplyDockDraft(chatIdentity, replyText, replySubject, next.length);
        void defaultDraftAttachmentStore.saveFiles(draftKey, next);
      }
      return next;
    });
  };

  // 主动点击引用某条消息时，自动同步该消息对应的发件号与收件人（优先使用有效 Reply-To）
  useEffect(() => {
    if (quotedMsg) {
      userEditedReplyFromRef.current = false;
      userEditedReplyToRef.current = false;
      if (quotedMsg.direction !== 'outbound') {
        const nextReplyTo = resolveInboundReplyAddress(quotedMsg);
        if (nextReplyTo) {
          setReplyToEmail(nextReplyTo);
        }
      }
      if (quotedMsg.account_id) {
        setReplyFromAccountId(quotedMsg.account_id);
      }
    }
  }, [quotedMsg]);

  // 自动匹配最合理的发件邮箱账号与回复目标地址（入站邮件优先匹配 Reply-To，回退 From / senderAddress）
  useEffect(() => {
    if (IS_LITE_EDITION || isOTPBot) return;
    if (activeChat.kind === 'channel') {
      if (
        !userEditedReplyFromRef.current ||
        !accounts.some((a) => a.id === replyFromAccountId)
      ) {
        setReplyFromAccountId(activeChat.accountId);
      }
      if (!userEditedReplyToRef.current) {
        setReplyToEmail(
          resolveReplyDockTargetEmail({
            activeChat,
            orderedMessages,
            quotedMsg,
          })
        );
      }
    } else if (activeChat.kind === 'sender') {
      if (!userEditedReplyToRef.current) {
        setReplyToEmail(
          resolveReplyDockTargetEmail({
            activeChat,
            orderedMessages,
            quotedMsg,
          })
        );
      }

      const refMsg = quotedMsg || orderedMessages[orderedMessages.length - 1];
      const preferredId =
        refMsg?.account_id ||
        currentSenderThread?.last_account_id ||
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

  const defaultReplyTarget = useMemo(() => {
    if (quotedMsg) return quotedMsg;
    for (let i = orderedMessages.length - 1; i >= 0; i--) {
      if (orderedMessages[i].direction !== 'outbound') {
        return orderedMessages[i];
      }
    }
    return orderedMessages[orderedMessages.length - 1] || null;
  }, [quotedMsg, orderedMessages]);

  const handleSendReply = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (IS_LITE_EDITION || sendingReply) return;
    const cleanText = replyText.trim();
    if (!cleanText && replyFiles.length === 0) return;
    if (!replyFromAccountId) {
      setSendErr(tr('请选择发件邮箱账号', 'Please select a sender mailbox'));
      return;
    }
    if (extractEmailAddresses(replyToEmail).length === 0) {
      setShowRecipientEdit(true);
      setSendErr(
        tr(
          '请填写有效的收件人邮箱地址',
          'Please enter a valid recipient email address'
        )
      );
      return;
    }

    const originIdentity = chatIdentity;
    setSendingReply(true);
    setSendErr('');
    try {
      const atts: OutgoingAttachmentInput[] = [];
      if (replyFiles.length > 0) {
        const { fileToOutgoingAttachment } = await import(
          '../TelegramComposeModal'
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

      // 发送成功后立即清除原会话的未发草稿（含截图附件）
      replyLoadGenRef.current += 1;
      clearReplyDockDraft(originIdentity);

      const stillInOriginChat =
        latestChatIdentityRef.current === originIdentity;
      if (stillInOriginChat) {
        setReplyText('');
        setReplyFiles([]);
        onClearQuotedMsg();
        setReplySubject('');
        setShowSubjectInput(false);
      }
      onSentMessage(sent, { stillInOriginChat });
      if (stillInOriginChat) {
        setTimeout(() => onScrollToBottom(true), 60);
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
      if (latestChatIdentityRef.current === originIdentity) {
        setSendingReply(false);
      }
    }
  };

  if (isOTPBot || IS_LITE_EDITION) {
    return (
      <footer className="px-3 sm:px-6 pb-3 pt-1.5 safe-area-bottom shrink-0">
        <div className="max-w-3xl mx-auto px-4 py-2 rounded-[18px] bg-[#f6f6f8] dark:bg-tg-dock-dark border border-black/[0.08] dark:border-white/[0.12] flex flex-wrap items-center justify-between gap-2">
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

  const canSend = !sendingReply && (Boolean(replyText.trim()) || replyFiles.length > 0);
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
          applyReplyFilesUpdate((prev) =>
            deduplicateAttachmentFiles(prev, dropped)
          );
        }
      }}
      className="px-3 sm:px-6 pb-3 pt-1.5 safe-area-bottom shrink-0 z-10"
    >
      <div
        className={`max-w-3xl mx-auto rounded-[20px] bg-white dark:bg-tg-dock-dark border shadow-[0_4px_18px_rgba(0,0,0,0.06)] dark:shadow-[0_4px_24px_rgba(0,0,0,0.28)] overflow-hidden transition-all ${
          isDraggingFiles
            ? 'border-dashed border-2 border-tg-accent ring-2 ring-tg-accent/20'
            : 'border-black/[0.10] dark:border-white/[0.14]'
        }`}
      >
        {/* 顶部引用上下文胶囊 */}
        <div className="m-2 mb-0 px-3 py-1.5 rounded-[12px] bg-emerald-500/[0.08] dark:bg-emerald-400/[0.09] border border-emerald-600/15 dark:border-emerald-400/16 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <Reply className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="font-semibold text-emerald-700 dark:text-emerald-400 shrink-0">
              {headerTitle}
            </span>
            {defaultReplyTarget?.subject && (
              <span className="text-[#6e6e73] dark:text-tg-muted truncate">
                · {defaultReplyTarget.subject}
              </span>
            )}
            {quotedMsg && (
              <button
                type="button"
                onClick={onClearQuotedMsg}
                title={tr('取消指定引用，恢复默认回复最新邮件', 'Clear quote')}
                className="p-0.5 rounded-full hover:bg-black/8 dark:hover:bg-white/10 text-[#8e8e93] cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0 ml-auto">
            {accounts.length > 1 && (
              <select
                value={replyFromAccountId}
                onChange={(e) => {
                  userEditedReplyFromRef.current = true;
                  setReplyFromAccountId(Number(e.target.value));
                }}
                title={tr('选择发件邮箱身份', 'Choose sender mailbox')}
                className="max-w-[144px] px-2 py-0.5 rounded-full bg-white/85 dark:bg-white/[0.08] border border-black/[0.08] dark:border-white/[0.1] text-[10.5px] font-medium text-[#3a3a3c] dark:text-tg-text outline-none truncate cursor-pointer"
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
              showRecipientEdit ||
              (activeChat.kind === 'sender' &&
                Boolean(activeChat.senderAddress) &&
                replyToEmail.trim().toLowerCase() !==
                  activeChat.senderAddress.trim().toLowerCase())) && (
              <input
                type="text"
                inputMode="email"
                value={replyToEmail}
                onChange={(e) => {
                  userEditedReplyToRef.current = true;
                  setReplyToEmail(e.target.value);
                }}
                placeholder={tr('收件人邮箱...', 'To email...')}
                className="w-36 sm:w-44 px-2 py-0.5 rounded-full bg-white/85 dark:bg-white/[0.08] border border-black/[0.08] dark:border-white/[0.1] text-[10.5px] text-[#1d1d1f] dark:text-tg-text outline-none focus:border-tg-accent"
              />
            )}

            <button
              type="button"
              onClick={() => setShowSubjectInput((v) => !v)}
              className="px-1.5 py-0.5 rounded-full text-[10.5px] font-medium text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white cursor-pointer"
            >
              {showSubjectInput
                ? tr('收起主题', 'Hide Subj')
                : tr('改主题', 'Subject')}
            </button>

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
                      writeReplyDockDraft(
                        chatIdentity,
                        replyText,
                        replySubject,
                        0
                      );
                      void defaultDraftAttachmentStore.removeFiles(
                        getReplyDockDraftKey(chatIdentity)
                      );
                    }
                  }
                  onOpenComposeWithDraft(
                    replyToEmail,
                    replyFromAccountId,
                    replyText,
                    replySubject,
                    carriedFiles
                  );
                }}
                title={tr('在窗口中打开完整写信器', 'Open in compose window')}
                className="p-1 rounded-full text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {showSubjectInput && (
          <div className="px-3 pt-2">
            <input
              type="text"
              value={replySubject}
              onChange={(e) => updateDraftSubject(e.target.value)}
              placeholder={tr(
                '可选：填写新邮件主题（留空默认 Re: 上一封主题）',
                'Optional: Custom subject (defaults to Re: previous)'
              )}
              className="w-full px-3 py-1.5 rounded-xl text-xs bg-black/[0.045] dark:bg-white/[0.07] text-[#1d1d1f] dark:text-tg-text outline-none focus:ring-1 focus:ring-tg-accent"
            />
          </div>
        )}

        {replyFiles.length > 0 && (
          <div className="px-3 pt-2 flex flex-wrap gap-1.5">
            {replyFiles.map((f, idx) => (
              <span
                key={`${f.name}-${idx}`}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[11px] text-[#3a3a3c] dark:text-tg-text"
              >
                <Paperclip className="w-3 h-3 text-tg-accent" />
                <span className="max-w-[140px] truncate">{f.name}</span>
                <button
                  type="button"
                  onClick={() =>
                    applyReplyFilesUpdate((prev) =>
                      prev.filter((_, i) => i !== idx)
                    )
                  }
                  title={tr('移除附件', 'Remove attachment')}
                  className="text-[#8e8e93] hover:text-rose-500 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}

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
                applyReplyFilesUpdate((prev) =>
                  deduplicateAttachmentFiles(prev, picked)
                );
              }
              e.target.value = '';
            }}
          />

          <textarea
            ref={replyInputRef}
            rows={1}
            value={replyText}
            onChange={(e) => updateDraftText(e.target.value)}
            onPaste={(e) => {
              const pasted = extractPastedImages(e.clipboardData);
              if (pasted.length > 0) {
                e.preventDefault();
                applyReplyFilesUpdate((prev) =>
                  deduplicateAttachmentFiles(prev, pasted)
                );
              }
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSendReply();
              }
            }}
            placeholder={tr(
              `回复 ${headerTitle}...（支持 ⌘V 粘贴截图）`,
              `Reply to ${headerTitle}... (⌘V to paste screenshot)`
            )}
            className="flex-1 max-h-28 py-1.5 px-1 bg-transparent text-[13.5px] text-[#1d1d1f] dark:text-tg-text placeholder:text-[#8e8e93] outline-none resize-none leading-relaxed"
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title={tr('添加附件或粘贴截图', 'Add attachment or paste screenshot')}
            aria-label={tr('添加附件', 'Add attachment')}
            className="w-8 h-8 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white flex items-center justify-center transition-colors shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>

          <button
            type="submit"
            disabled={!canSend}
            title={tr('发送回信 (⌘+Enter)', 'Send reply (⌘+Enter)')}
            aria-label={tr('发送', 'Send')}
            className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-all cursor-pointer ${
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
