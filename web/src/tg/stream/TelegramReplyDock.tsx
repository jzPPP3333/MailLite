import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Copy,
  KeyRound,
  Link2,
  Loader2,
  Maximize2,
  Paperclip,
  Reply,
  Send,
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
import type { ActiveChatTarget } from '../TelegramChatList';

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
  onClearQuotedMsg: () => void;
  onCopyTextWithKey: (val: string, key: string | number) => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  onMarkChatAllRead: () => void;
  onOpenComposeWithDraft?: (toEmail: string, defaultAccountId?: number) => void;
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

  // 记录用户在当前对话中是否手动改过发件身份或收件人，避免后台 SSE 同步静默覆盖
  const userEditedReplyFromRef = useRef(false);
  const userEditedReplyToRef = useRef(false);
  const latestChatIdentityRef = useRef(chatIdentity);
  latestChatIdentityRef.current = chatIdentity;

  useEffect(() => {
    setReplyText('');
    setReplyFiles([]);
    setReplySubject('');
    setShowSubjectInput(false);
    setShowRecipientEdit(false);
    setSendErr('');
    setSendingReply(false);
    userEditedReplyFromRef.current = false;
    userEditedReplyToRef.current = false;
  }, [chatIdentity]);

  // 主动点击引用某条消息时，自动同步该消息对应的发件号与收件人
  useEffect(() => {
    if (quotedMsg) {
      userEditedReplyFromRef.current = false;
      userEditedReplyToRef.current = false;
      if (quotedMsg.from_address && quotedMsg.direction !== 'outbound') {
        setReplyToEmail(quotedMsg.from_address);
      }
      if (quotedMsg.account_id) {
        setReplyFromAccountId(quotedMsg.account_id);
      }
    }
  }, [quotedMsg]);

  // 自动匹配最合理的发件邮箱账号与回复目标地址（尊重用户已手动选择的发件号/收件人）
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
        const targetMsg =
          quotedMsg ||
          [...orderedMessages]
            .reverse()
            .find((m) => m.direction !== 'outbound' && m.from_address);
        setReplyToEmail(targetMsg?.from_address || '');
      }
    } else if (activeChat.kind === 'sender') {
      if (!userEditedReplyToRef.current) {
        const targetAddr =
          (quotedMsg?.direction !== 'outbound' && quotedMsg?.from_address) ||
          activeChat.senderAddress ||
          (activeChat.senderKey.includes('@') ? activeChat.senderKey : '');
        setReplyToEmail(targetAddr);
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
    } catch (err: any) {
      if (latestChatIdentityRef.current === originIdentity) {
        setSendErr(err.message || tr('SMTP 发送失败', 'SMTP send failed'));
      }
    } finally {
      if (latestChatIdentityRef.current === originIdentity) {
        setSendingReply(false);
      }
    }
  };

  if (isOTPBot || IS_LITE_EDITION) {
    return (
      <footer className="min-h-13 px-3 sm:px-6 py-2 safe-area-bottom bg-white/95 dark:bg-tg-panel/95 backdrop-blur-md border-t border-slate-200/80 dark:border-tg-canvas shrink-0">
        <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 text-xs text-slate-500 dark:text-tg-muted tabular-nums">
            {isOTPBot && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 text-[11px] font-semibold shrink-0">
                <KeyRound className="w-3 h-3" />
                <span>{tr('验证码聚合', 'OTP Feed')}</span>
              </span>
            )}
            <span className="truncate text-[11px] text-slate-500 dark:text-tg-subtle">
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
                    : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-tg-input dark:hover:bg-tg-hover text-slate-700 dark:text-tg-muted'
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

  return (
    <form
      onSubmit={handleSendReply}
      className="px-2.5 sm:px-6 pb-2.5 pt-1 safe-area-bottom shrink-0 z-10"
    >
      <div className="max-w-3xl mx-auto rounded-2xl bg-white/96 dark:bg-tg-panel/96 backdrop-blur-md border border-slate-200/90 dark:border-tg-elevated shadow-md overflow-hidden">
        {/* 船坞顶部：柔和同色系回复上下文胶囊条 + 发件身份切换 */}
        <div className="m-1.5 mb-0 px-2.5 py-1.5 rounded-xl bg-tg-accent/8 dark:bg-tg-elevated/75 border border-tg-accent/18 dark:border-tg-selected-border/35 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <Reply className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft shrink-0" />
            <span className="font-semibold text-tg-accent-ink dark:text-tg-accent-bright shrink-0">
              {headerTitle}
            </span>
            {defaultReplyTarget?.subject && (
              <span className="text-slate-500 dark:text-tg-muted truncate">
                · {defaultReplyTarget.subject}
              </span>
            )}
            {quotedMsg && (
              <button
                type="button"
                onClick={onClearQuotedMsg}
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
                onChange={(e) => {
                  userEditedReplyFromRef.current = true;
                  setReplyFromAccountId(Number(e.target.value));
                }}
                title={tr('选择发件邮箱身份', 'Choose sender mailbox')}
                className="max-w-[156px] px-2 py-0.5 rounded-full bg-white/85 dark:bg-tg-panel/85 border border-slate-200/80 dark:border-tg-border-strong text-[10.5px] font-medium text-slate-700 dark:text-slate-200 outline-none truncate cursor-pointer"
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
                onChange={(e) => {
                  userEditedReplyToRef.current = true;
                  setReplyToEmail(e.target.value);
                }}
                placeholder={tr('收件人邮箱...', 'To email...')}
                className="w-36 sm:w-44 px-2 py-0.5 rounded-full bg-white/85 dark:bg-tg-panel/85 border border-slate-200/80 dark:border-tg-border-strong text-[10.5px] text-slate-800 dark:text-slate-100 outline-none focus:border-tg-accent"
              />
            )}

            <button
              type="button"
              onClick={() => setShowSubjectInput((v) => !v)}
              className="px-1.5 py-0.5 rounded-full text-[10.5px] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:bg-tg-accent/10 cursor-pointer"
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
                className="p-1 rounded-full text-slate-500 hover:text-tg-accent-ink dark:text-tg-muted dark:hover:text-white cursor-pointer"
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
              className="w-full px-2.5 py-1 rounded-lg text-xs bg-slate-100 dark:bg-tg-input text-slate-900 dark:text-white outline-none focus:ring-1 focus:ring-tg-accent"
            />
          </div>
        )}

        {replyFiles.length > 0 && (
          <div className="px-3 pt-1.5 flex flex-wrap gap-1.5">
            {replyFiles.map((f, idx) => (
              <span
                key={idx}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-tg-input text-[11px] text-slate-700 dark:text-slate-200"
              >
                <Paperclip className="w-3 h-3 text-tg-accent" />
                <span className="max-w-[140px] truncate">{f.name}</span>
                <button
                  type="button"
                  onClick={() =>
                    setReplyFiles((prev) => prev.filter((_, i) => i !== idx))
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
            className="w-9 h-9 rounded-full text-slate-500 hover:text-tg-accent-ink hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-input flex items-center justify-center transition-colors shrink-0 cursor-pointer"
          >
            <Paperclip className="w-4 h-4" />
          </button>

          <textarea
            ref={replyInputRef}
            rows={1}
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSendReply();
              }
            }}
            placeholder={tr(
              `回复 ${headerTitle}...（⌘+Enter 发送）`,
              `Reply to ${headerTitle}... (⌘+Enter to send)`
            )}
            className="flex-1 max-h-28 py-2 px-1.5 bg-transparent text-xs sm:text-[13.5px] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-tg-faint outline-none resize-none leading-relaxed"
          />

          <button
            type="submit"
            disabled={
              sendingReply || (!replyText.trim() && replyFiles.length === 0)
            }
            title={tr('通过 SMTP 发送回信', 'Send reply via SMTP')}
            className="w-9 h-9 rounded-full bg-tg-accent hover:bg-tg-accent-hover disabled:bg-slate-200 dark:disabled:bg-tg-input disabled:text-slate-400 dark:disabled:text-tg-faint text-white flex items-center justify-center shadow-xs shrink-0 transition-all cursor-pointer"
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
  );
};
