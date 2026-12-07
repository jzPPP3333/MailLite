import React, { useEffect, useRef, useState } from 'react';
import { X, Send, Paperclip, Loader2, Trash2 } from 'lucide-react';
import {
  api,
  type Account,
  type MessageSummary,
  type OutgoingAttachmentInput,
} from '../api/client';
import { trStatic, useI18n } from '../i18n';
import { formatTGBytes } from './tgUtils';

interface TelegramComposeModalProps {
  open: boolean;
  accounts: Account[];
  defaultAccountId?: number;
  defaultTo?: string;
  onClose: () => void;
  onSent: (sent: MessageSummary) => void;
}

export async function fileToOutgoingAttachment(
  file: File
): Promise<OutgoingAttachmentInput> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      const b64 = comma >= 0 ? result.slice(comma + 1) : result;
      resolve({
        filename: file.name,
        content_type: file.type || 'application/octet-stream',
        data_base64: b64,
      });
    };
    reader.onerror = () =>
      reject(
        new Error(
          trStatic(`读取文件 ${file.name} 失败`, `Failed to read file ${file.name}`)
        )
      );
    reader.readAsDataURL(file);
  });
}

export const TelegramComposeModal: React.FC<TelegramComposeModalProps> = ({
  open,
  accounts,
  defaultAccountId,
  defaultTo = '',
  onClose,
  onSent,
}) => {
  const { tr } = useI18n();
  const [fromAccountId, setFromAccountId] = useState<number>(0);
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [errMsg, setErrMsg] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);

  // 仅在弹窗从关闭转为打开时初始化草稿，避免后台 SSE 刷新 accounts 导致输入被清空
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open) return;

    const enabledAccs = accounts.filter((a) => a.enabled);
    const preferred =
      (defaultAccountId &&
        enabledAccs.find((a) => a.id === defaultAccountId)?.id) ||
      enabledAccs[0]?.id ||
      accounts[0]?.id ||
      0;

    if (justOpened) {
      setTo(defaultTo);
      setSubject('');
      setBody('');
      setFiles([]);
      setErrMsg('');
      setFromAccountId(preferred);
    } else if (
      preferred > 0 &&
      (fromAccountId === 0 || !accounts.some((a) => a.id === fromAccountId))
    ) {
      setFromAccountId(preferred);
    }
  }, [open, defaultAccountId, defaultTo, accounts, fromAccountId]);

  if (!open) return null;

  const submitMail = async () => {
    if (sending) return;
    if (!fromAccountId) {
      setErrMsg(
        tr(
          '请先添加并发件可用的邮箱账号',
          'Please add an active mailbox account first'
        )
      );
      return;
    }
    setSending(true);
    setErrMsg('');
    try {
      const atts: OutgoingAttachmentInput[] = [];
      for (const f of files) {
        atts.push(await fileToOutgoingAttachment(f));
      }
      const sent = await api.sendTGMail({
        account_id: fromAccountId,
        to: to.trim(),
        subject: subject.trim(),
        text_body: body,
        attachments: atts,
      });
      onSent(sent);
      onClose();
    } catch (err: any) {
      setErrMsg(err.message || tr('发送邮件失败', 'Failed to send email'));
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitMail();
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-tg-panel border border-slate-200 dark:border-tg-elevated shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-tg-border flex items-center justify-between">
          <span className="text-sm font-semibold text-slate-900 dark:text-white">
            {tr('发起新邮件对话（SMTP）', 'New Email Message (SMTP)')}
          </span>
          <button
            type="button"
            onClick={onClose}
            title={tr('关闭', 'Close')}
            className="p-1 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-tg-hover cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-xs">
          <div>
            <label className="block font-medium text-slate-600 dark:text-tg-muted mb-1">
              {tr(
                '发件邮箱账号（自动遵循该号代理分流规则）',
                'From Mailbox (follows account proxy routing)'
              )}
            </label>
            <select
              value={fromAccountId}
              onChange={(e) => setFromAccountId(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-tg-input border border-slate-200 dark:border-tg-border-strong text-slate-900 dark:text-white outline-none focus:border-tg-accent"
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.display_name
                    ? `${acc.display_name} (${acc.email})`
                    : acc.email}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block font-medium text-slate-600 dark:text-tg-muted mb-1">
              {tr('收件人邮箱', 'To')}
            </label>
            <input
              type="email"
              required
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder={tr('例如 friend@example.com', 'e.g. friend@example.com')}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-tg-input border border-slate-200 dark:border-tg-border-strong text-slate-900 dark:text-white outline-none focus:border-tg-accent"
            />
          </div>

          <div>
            <label className="block font-medium text-slate-600 dark:text-tg-muted mb-1">
              {tr(
                '邮件主题（选填，留空自动摘取正文首句）',
                'Subject (optional, defaults to first sentence)'
              )}
            </label>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={tr('输入邮件主题...', 'Enter email subject...')}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-tg-input border border-slate-200 dark:border-tg-border-strong text-slate-900 dark:text-white outline-none focus:border-tg-accent"
            />
          </div>

          <div>
            <label className="block font-medium text-slate-600 dark:text-tg-muted mb-1">
              {tr('消息内容', 'Message')}
            </label>
            <textarea
              rows={5}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && to.trim()) {
                  e.preventDefault();
                  void submitMail();
                }
              }}
              placeholder={tr(
                '像发 Telegram 消息一样输入正文...（⌘+Enter 发送）',
                'Write your message like a Telegram chat... (⌘+Enter to send)'
              )}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-tg-input border border-slate-200 dark:border-tg-border-strong text-slate-900 dark:text-white outline-none focus:border-tg-accent resize-none leading-relaxed"
            />
          </div>

          {files.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {files.map((f, idx) => (
                <span
                  key={idx}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-tg-input text-slate-700 dark:text-slate-200"
                >
                  <Paperclip className="w-3 h-3 text-tg-accent" />
                  <span className="max-w-[160px] truncate">{f.name}</span>
                  <span className="text-[10px] text-slate-400">
                    ({formatTGBytes(f.size)})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setFiles((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="text-slate-400 hover:text-rose-500 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {errMsg && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-600 dark:text-rose-300">
              {errMsg}
            </div>
          )}
        </div>

        <div className="px-5 py-3 bg-slate-50 dark:bg-tg-canvas-deep border-t border-slate-100 dark:border-tg-border flex items-center justify-between">
          <div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const picked = Array.from(e.target.files || []);
                if (picked.length > 0) {
                  setFiles((prev) => [...prev, ...picked]);
                }
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-slate-600 dark:text-tg-muted hover:bg-slate-200/70 dark:hover:bg-tg-hover cursor-pointer"
            >
              <Paperclip className="w-3.5 h-3.5" />
              <span>{tr('添加附件', 'Attach Files')}</span>
            </button>
          </div>

          <button
            type="submit"
            disabled={sending}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-tg-accent hover:bg-tg-accent-hover text-white text-xs font-semibold shadow-xs cursor-pointer disabled:opacity-60"
          >
            {sending ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>
              {sending
                ? tr('正在通过 SMTP 发送...', 'Sending via SMTP...')
                : tr('立即发送', 'Send Now')}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
};
