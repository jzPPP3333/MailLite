import React, { useEffect, useRef, useState } from 'react';
import {
  Forward,
  Loader2,
  Paperclip,
  Reply,
  ReplyAll,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  api,
  type Account,
  type Attachment,
  type MessageDetail,
  type MessageSummary,
  type OutgoingAttachmentInput,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { trStatic, useI18n } from '../i18n';
import {
  deduplicateAttachmentFiles,
  defaultDraftAttachmentStore,
} from '../utils/composeDraftStore';
import { formatTGBytes } from './tgUtils';

export type ComposeMode = 'compose' | 'reply' | 'reply_all' | 'forward';

export interface TelegramComposeModalProps {
  open: boolean;
  accounts: Account[];
  mode?: ComposeMode;
  defaultAccountId?: number;
  defaultTo?: string;
  initialCc?: string;
  initialSubject?: string;
  initialBody?: string;
  initialFiles?: File[];
  replyToMsgId?: number;
  forwardFromMsgId?: number;
  forwardedAttachmentsHint?: Attachment[];
  onClose: () => void;
  onSent: (sent: MessageSummary) => void;
}

interface StoredComposeDraft {
  mode: ComposeMode;
  accountId?: number;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  attachmentCount?: number;
  updatedAt: number;
}

export function extractEmailAddresses(raw?: string): string[] {
  if (!raw) return [];
  const parts = raw.split(/[,;]+/);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const angleMatch = trimmed.match(/<([^<>@\s]+@[^<>@\s]+)>/);
    const candidate = angleMatch
      ? angleMatch[1].trim()
      : trimmed.replace(/^["']+|["']+$/g, '').trim();
    if (candidate.includes('@')) {
      const lower = candidate.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        result.push(candidate);
      }
    }
  }
  return result;
}

export function canMessageReplyAll(
  detail: Pick<
    MessageSummary,
    'account_email' | 'from_address' | 'to_address' | 'cc_address' | 'direction'
  >
): boolean {
  if (Boolean(detail.cc_address && detail.cc_address.trim())) {
    return true;
  }
  const self = (detail.account_email || '').trim().toLowerCase();
  const toList = extractEmailAddresses(detail.to_address).filter(
    (addr) => addr.toLowerCase() !== self
  );
  if (detail.direction === 'outbound') {
    return toList.length > 1;
  }
  const primaryReplyTo = (detail.from_address || '').trim().toLowerCase();
  const extraRecipients = toList.filter(
    (addr) => addr.toLowerCase() !== primaryReplyTo
  );
  return extraRecipients.length > 0;
}

export interface ComposePresetState {
  mode: ComposeMode;
  defaultAccountId: number;
  defaultTo: string;
  initialCc: string;
  initialSubject: string;
  initialBody: string;
  replyToMsgId?: number;
  forwardFromMsgId?: number;
  forwardedAttachmentsHint?: Attachment[];
}

export function buildComposePresetFromDetail(
  detail: MessageDetail,
  mode: 'reply' | 'reply_all' | 'forward',
  isEn: boolean
): ComposePresetState {
  const self = (detail.account_email || '').trim().toLowerCase();
  const rawSubject = (detail.subject || '').trim();
  const dateStr = new Date(detail.received_at).toLocaleString(
    isEn ? 'en-US' : 'zh-CN',
    { hour12: false }
  );
  const senderLine = detail.from_name
    ? `${detail.from_name} <${detail.from_address}>`
    : detail.from_address;
  const plainSrc = (detail.text_body || detail.snippet || '').trim();

  if (mode === 'forward') {
    const subject = /^\s*(fwd?|转发)\s*[:：]/i.test(rawSubject)
      ? rawSubject
      : rawSubject
      ? `Fwd: ${rawSubject}`
      : 'Fwd:';
    const fwdHeader = isEn
      ? '---------- Forwarded message ----------'
      : '---------- 转发的邮件 ----------';
    const metaLines = [
      fwdHeader,
      `${isEn ? 'From' : '发件人'}: ${senderLine}`,
      `${isEn ? 'Date' : '时间'}: ${dateStr}`,
      `${isEn ? 'Subject' : '主题'}: ${rawSubject}`,
      `${isEn ? 'To' : '收件人'}: ${detail.to_address || ''}`,
      ...(detail.cc_address?.trim()
        ? [`${isEn ? 'Cc' : '抄送'}: ${detail.cc_address.trim()}`]
        : []),
    ].join('\n');
    const nonInlineAtts = (detail.attachments || []).filter((a) => !a.is_inline);

    return {
      mode: 'forward',
      defaultAccountId: detail.account_id,
      defaultTo: '',
      initialCc: '',
      initialSubject: subject,
      initialBody: `\n\n${metaLines}\n\n${plainSrc}`,
      forwardFromMsgId: detail.id,
      forwardedAttachmentsHint: nonInlineAtts,
    };
  }

  const subject = /^\s*(re|回复|答复)\s*[:：]/i.test(rawSubject)
    ? rawSubject
    : rawSubject
    ? `Re: ${rawSubject}`
    : 'Re:';

  let defaultTo = '';
  let initialCc = '';
  if (detail.direction === 'outbound') {
    const outToList = extractEmailAddresses(detail.to_address);
    defaultTo = outToList.join(', ') || detail.to_address || '';
    if (mode === 'reply_all' && detail.cc_address?.trim()) {
      initialCc = extractEmailAddresses(detail.cc_address)
        .filter((a) => a.toLowerCase() !== self)
        .join(', ');
    }
  } else {
    const primary = (detail.from_address || '').trim();
    defaultTo = primary;
    if (mode === 'reply_all') {
      const primaryLower = primary.toLowerCase();
      const combined = [
        ...extractEmailAddresses(detail.to_address),
        ...extractEmailAddresses(detail.cc_address),
      ];
      const seen = new Set<string>([self, primaryLower]);
      const ccList: string[] = [];
      for (const addr of combined) {
        const low = addr.toLowerCase();
        if (!seen.has(low)) {
          seen.add(low);
          ccList.push(addr);
        }
      }
      initialCc = ccList.join(', ');
    }
  }

  const quoteHeader = isEn
    ? `On ${dateStr}, ${senderLine} wrote:`
    : `在 ${dateStr}，${senderLine} 写道：`;
  const quotedBody = plainSrc
    ? plainSrc
        .split('\n')
        .slice(0, 120)
        .map((line) => `> ${line}`)
        .join('\n')
    : '';

  return {
    mode,
    defaultAccountId: detail.account_id,
    defaultTo,
    initialCc,
    initialSubject: subject,
    initialBody: quotedBody ? `\n\n${quoteHeader}\n${quotedBody}` : '',
    replyToMsgId: detail.id,
  };
}

export function extractClipboardImageFiles(
  clipboardData: DataTransfer | null
): File[] {
  if (!clipboardData || !clipboardData.items) return [];
  const extracted: File[] = [];
  const now = new Date();
  const stamp = `${String(now.getHours()).padStart(2, '0')}${String(
    now.getMinutes()
  ).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;

  for (let i = 0; i < clipboardData.items.length; i++) {
    const item = clipboardData.items[i];
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const blob = item.getAsFile();
      if (!blob) continue;
      const subType = (blob.type.split('/')[1] || 'png')
        .toLowerCase()
        .replace('jpeg', 'jpg')
        .replace(/[^a-z0-9]/g, '');
      const ext = subType || 'png';
      const suffix = extracted.length > 0 ? `-${extracted.length + 1}` : '';
      const filename = `screenshot-${stamp}${suffix}.${ext}`;
      extracted.push(
        new File([blob], filename, {
          type: blob.type || 'image/png',
          lastModified: Date.now(),
        })
      );
    }
  }
  return extracted;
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

function getComposeDraftStorageKey(
  replyToMsgId?: number,
  forwardFromMsgId?: number,
  defaultTo?: string
): string {
  const refId = replyToMsgId || forwardFromMsgId;
  if (refId) {
    return `mh_compose_draft_msg_${refId}`;
  }
  const cleanTo = (defaultTo || '').trim().toLowerCase();
  return cleanTo ? `mh_compose_draft_to:${cleanTo}` : 'mh_compose_draft_new';
}

export const TelegramComposeModal: React.FC<TelegramComposeModalProps> = ({
  open,
  accounts,
  mode = 'compose',
  defaultAccountId,
  defaultTo = '',
  initialCc = '',
  initialSubject = '',
  initialBody = '',
  initialFiles,
  replyToMsgId,
  forwardFromMsgId,
  forwardedAttachmentsHint,
  onClose,
  onSent,
}) => {
  const { tr } = useI18n();
  const [fromAccountId, setFromAccountId] = useState<number>(0);
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [bcc, setBcc] = useState('');
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [restoredDraft, setRestoredDraft] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [sending, setSending] = useState(false);
  const [errMsg, setErrMsg] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toInputRef = useRef<HTMLInputElement | null>(null);
  const ccInputRef = useRef<HTMLInputElement | null>(null);
  const bccInputRef = useRef<HTMLInputElement | null>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const wasOpenRef = useRef(false);
  const isDirtyRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const loadGenRef = useRef(0);
  const hydratingFilesRef = useRef(false);
  const expectedHydratingCountRef = useRef(0);
  const prevSavedFilesRef = useRef<File[]>(files);
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragDepthRef = useRef(0);

  const draftStorageKey = getComposeDraftStorageKey(
    replyToMsgId,
    forwardFromMsgId,
    defaultTo
  );

  const latestDraftStateRef = useRef({
    mode,
    fromAccountId,
    to,
    cc,
    bcc,
    subject,
    body,
    files,
    draftStorageKey,
  });
  latestDraftStateRef.current = {
    mode,
    fromAccountId,
    to,
    cc,
    bcc,
    subject,
    body,
    files,
    draftStorageKey,
  };

  const commitDraftSnapshot = () => {
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    if (!isDirtyRef.current) {
      pendingSaveRef.current = false;
      return;
    }
    pendingSaveRef.current = false;

    const snap = latestDraftStateRef.current;
    const isHydrating = hydratingFilesRef.current;
    const effectiveAttachmentCount =
      snap.files.length > 0
        ? snap.files.length
        : isHydrating
        ? expectedHydratingCountRef.current
        : 0;
    const hasAnyContent = Boolean(
      snap.to.trim() ||
        snap.cc.trim() ||
        snap.bcc.trim() ||
        snap.subject.trim() ||
        snap.body.trim() ||
        effectiveAttachmentCount > 0
    );

    try {
      if (!hasAnyContent) {
        localStorage.removeItem(snap.draftStorageKey);
        if (!isHydrating) {
          void defaultDraftAttachmentStore.removeFiles(snap.draftStorageKey);
        }
      } else {
        const payload: StoredComposeDraft = {
          mode: snap.mode,
          accountId: snap.fromAccountId,
          to: snap.to,
          cc: snap.cc,
          bcc: snap.bcc,
          subject: snap.subject,
          body: snap.body,
          attachmentCount: effectiveAttachmentCount,
          updatedAt: Date.now(),
        };
        localStorage.setItem(snap.draftStorageKey, JSON.stringify(payload));
        if (!isHydrating) {
          if (snap.files.length > 0) {
            void defaultDraftAttachmentStore.saveFiles(
              snap.draftStorageKey,
              snap.files
            );
          } else {
            void defaultDraftAttachmentStore.removeFiles(snap.draftStorageKey);
          }
        }
      }
    } catch {
      // 即使 localStorage 配额受限，仍确保截图/附件在 L1 内存与 IndexedDB 中可靠保存
      if (!isHydrating && snap.files.length > 0) {
        void defaultDraftAttachmentStore.saveFiles(
          snap.draftStorageKey,
          snap.files
        );
      }
    }
  };

  const flushPendingDraftSave = () => {
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    if (isDirtyRef.current && pendingSaveRef.current) {
      commitDraftSnapshot();
    }
  };

  const flushPendingDraftSaveRef = useRef(flushPendingDraftSave);
  flushPendingDraftSaveRef.current = flushPendingDraftSave;

  // 组件卸载或浏览器刷新/关闭标签页前强制落盘未满防抖窗口的草稿（防止粘贴或打字后即刻关窗丢失）
  useEffect(() => {
    const onPageHide = () => flushPendingDraftSaveRef.current();
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
      flushPendingDraftSaveRef.current();
    };
  }, []);

  // 打开弹窗时初始化预设或恢复本地草稿（含 L1 内存 / L2 IndexedDB 截图与附件）
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open) {
      flushPendingDraftSaveRef.current();
      setIsDraggingFiles(false);
      dragDepthRef.current = 0;
      return;
    }

    const enabledAccs = accounts.filter((a) => a.enabled);
    const preferred =
      (defaultAccountId &&
        accounts.find((a) => a.id === defaultAccountId)?.id) ||
      enabledAccs[0]?.id ||
      accounts[0]?.id ||
      0;

    if (justOpened) {
      const myGen = ++loadGenRef.current;
      const incomingFiles =
        initialFiles && initialFiles.length > 0 ? [...initialFiles] : [];
      const cachedDraftFiles =
        incomingFiles.length === 0
          ? defaultDraftAttachmentStore.getMemoryFiles(draftStorageKey) || []
          : [];

      const initialResolvedFiles =
        incomingFiles.length > 0 ? incomingFiles : cachedDraftFiles;
      prevSavedFilesRef.current = initialResolvedFiles;
      setFiles(initialResolvedFiles);
      setErrMsg('');

      let loadedDraft: StoredComposeDraft | null = null;
      try {
        const raw = localStorage.getItem(draftStorageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as StoredComposeDraft;
          const hasStoredText = Boolean(
            parsed?.to?.trim() ||
              parsed?.cc?.trim() ||
              parsed?.bcc?.trim() ||
              parsed?.subject?.trim() ||
              parsed?.body?.trim()
          );
          const hasStoredAttachments =
            (parsed?.attachmentCount ?? 0) > 0 || cachedDraftFiles.length > 0;
          if (
            parsed &&
            (!parsed.mode || parsed.mode === mode) &&
            (hasStoredText || hasStoredAttachments)
          ) {
            loadedDraft = parsed;
          }
        }
      } catch {
        // ignore corrupted draft
      }

      const explicitTo = defaultTo.trim();
      const hasExplicitInlineDraft =
        mode === 'compose' &&
        !replyToMsgId &&
        !forwardFromMsgId &&
        Boolean(
          initialBody.trim() ||
            initialSubject.trim() ||
            incomingFiles.length > 0
        );

      isDirtyRef.current = hasExplicitInlineDraft || incomingFiles.length > 0;
      pendingSaveRef.current = isDirtyRef.current;

      if (loadedDraft) {
        const draftAccId =
          (loadedDraft.accountId &&
            accounts.find((a) => a.id === loadedDraft!.accountId)?.id) ||
          preferred;
        const draftTo = (loadedDraft.to || '').trim();
        const draftMatchesExplicitTo =
          Boolean(explicitTo) &&
          Boolean(draftTo) &&
          (draftTo.toLowerCase() === explicitTo.toLowerCase() ||
            (() => {
              const expAddrs = extractEmailAddresses(explicitTo).map((a) =>
                a.toLowerCase()
              );
              const dftAddrs = extractEmailAddresses(draftTo).map((a) =>
                a.toLowerCase()
              );
              return (
                expAddrs.length > 0 &&
                expAddrs.every((addr) => dftAddrs.includes(addr))
              );
            })());
        const resolvedTo = explicitTo
          ? draftMatchesExplicitTo
            ? draftTo
            : explicitTo
          : draftTo || defaultTo;

        setFromAccountId(
          hasExplicitInlineDraft && defaultAccountId ? preferred : draftAccId
        );
        setTo(resolvedTo);
        setCc(loadedDraft.cc || '');
        setBcc(loadedDraft.bcc || '');
        setShowCc(Boolean(loadedDraft.cc?.trim() || initialCc.trim()));
        setShowBcc(Boolean(loadedDraft.bcc?.trim()));
        setSubject(
          hasExplicitInlineDraft
            ? initialSubject.trim()
              ? initialSubject
              : loadedDraft.subject || ''
            : loadedDraft.subject || ''
        );
        setBody(
          hasExplicitInlineDraft
            ? initialBody.trim()
              ? initialBody
              : loadedDraft.body || ''
            : loadedDraft.body || ''
        );
        setRestoredDraft(!hasExplicitInlineDraft);
      } else {
        setFromAccountId(preferred);
        setTo(defaultTo);
        setCc(initialCc);
        setBcc('');
        setShowCc(Boolean(initialCc.trim()));
        setShowBcc(false);
        setSubject(initialSubject);
        setBody(initialBody);
        setRestoredDraft(
          !hasExplicitInlineDraft && cachedDraftFiles.length > 0
        );
      }

      // 若 L1 内存未命中（例如刚刷新页面或重启客户端），从 L2 IndexedDB 异步恢复截图/附件
      const expectedCount = loadedDraft?.attachmentCount ?? 0;
      const shouldHydrateFromIDB =
        incomingFiles.length === 0 &&
        cachedDraftFiles.length === 0 &&
        (expectedCount > 0 || (!loadedDraft && !hasExplicitInlineDraft));

      expectedHydratingCountRef.current = shouldHydrateFromIDB
        ? expectedCount
        : 0;
      hydratingFilesRef.current = shouldHydrateFromIDB;

      if (shouldHydrateFromIDB) {
        void defaultDraftAttachmentStore
          .loadFiles(draftStorageKey)
          .then((restoredFiles) => {
            if (loadGenRef.current !== myGen) return;
            hydratingFilesRef.current = false;
            expectedHydratingCountRef.current = 0;
            if (restoredFiles.length > 0) {
              setFiles((prev) => {
                const merged =
                  prev.length > 0
                    ? deduplicateAttachmentFiles(restoredFiles, prev)
                    : restoredFiles;
                prevSavedFilesRef.current = merged;
                latestDraftStateRef.current = {
                  ...latestDraftStateRef.current,
                  files: merged,
                };
                return merged;
              });
              if (!hasExplicitInlineDraft) {
                setRestoredDraft(true);
              }
              if (isDirtyRef.current) {
                pendingSaveRef.current = true;
                flushPendingDraftSaveRef.current();
              }
            }
          })
          .catch(() => {
            if (loadGenRef.current === myGen) {
              hydratingFilesRef.current = false;
              expectedHydratingCountRef.current = 0;
            }
          });
      }

      window.setTimeout(() => {
        if (mode === 'reply' || mode === 'reply_all') {
          const area = bodyTextareaRef.current;
          if (area) {
            area.focus();
            area.setSelectionRange(0, 0);
            area.scrollTop = 0;
          }
        } else if (!explicitTo && !loadedDraft?.to?.trim()) {
          toInputRef.current?.focus();
        } else {
          bodyTextareaRef.current?.focus();
        }
      }, 25);
    } else if (
      preferred > 0 &&
      (fromAccountId === 0 || !accounts.some((a) => a.id === fromAccountId))
    ) {
      setFromAccountId(preferred);
    }
  }, [
    open,
    mode,
    defaultAccountId,
    defaultTo,
    initialCc,
    initialSubject,
    initialBody,
    initialFiles,
    replyToMsgId,
    forwardFromMsgId,
    draftStorageKey,
    accounts,
    fromAccountId,
  ]);

  // 附件变更立即落盘，文本输入走 250ms 防抖保存本地草稿
  useEffect(() => {
    if (!open || !isDirtyRef.current) return;
    pendingSaveRef.current = true;

    const filesChanged = prevSavedFilesRef.current !== files;
    if (filesChanged) {
      prevSavedFilesRef.current = files;
      commitDraftSnapshot();
      return;
    }

    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      draftTimerRef.current = null;
      commitDraftSnapshot();
    }, 250);

    return () => {
      if (draftTimerRef.current) {
        clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
      }
    };
  }, [
    open,
    mode,
    fromAccountId,
    to,
    cc,
    bcc,
    subject,
    body,
    files,
    draftStorageKey,
  ]);

  // 支持 Esc 关闭写信窗（严格守卫 IME 输入法，并在关闭前强制落盘草稿）
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape' && !sending) {
        ev.preventDefault();
        ev.stopPropagation();
        flushPendingDraftSaveRef.current();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, sending, onClose]);

  if (IS_LITE_EDITION || !open) return null;

  const handleRequestClose = () => {
    flushPendingDraftSave();
    onClose();
  };

  const clearSavedDraft = () => {
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    loadGenRef.current += 1;
    hydratingFilesRef.current = false;
    expectedHydratingCountRef.current = 0;
    pendingSaveRef.current = false;
    isDirtyRef.current = false;
    try {
      localStorage.removeItem(draftStorageKey);
    } catch {
      // ignore
    }
    void defaultDraftAttachmentStore.removeFiles(draftStorageKey);
    prevSavedFilesRef.current = [];
    setRestoredDraft(false);
    setFiles([]);
    setTo(defaultTo);
    setCc(initialCc);
    setBcc('');
    setShowCc(Boolean(initialCc.trim()));
    setShowBcc(false);
    setSubject(initialSubject);
    setBody(initialBody);
  };

  const markDirty = () => {
    isDirtyRef.current = true;
    pendingSaveRef.current = true;
  };

  const updateAttachments = (updater: (prev: File[]) => File[]) => {
    markDirty();
    setFiles((prev) => {
      const next = updater(prev);
      latestDraftStateRef.current = {
        ...latestDraftStateRef.current,
        files: next,
      };
      return next;
    });
  };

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
    const parsedTo = extractEmailAddresses(to);
    if (parsedTo.length === 0) {
      setErrMsg(
        tr(
          '请填写至少一个有效的收件人邮箱地址',
          'Please enter at least one valid recipient email address'
        )
      );
      toInputRef.current?.focus();
      return;
    }

    setSending(true);
    setErrMsg('');
    try {
      const atts: OutgoingAttachmentInput[] = [];
      for (const f of files) {
        atts.push(await fileToOutgoingAttachment(f));
      }
      const sent = await api.sendMail({
        account_id: fromAccountId,
        to: to.trim(),
        cc: showCc && cc.trim() ? cc.trim() : undefined,
        bcc: showBcc && bcc.trim() ? bcc.trim() : undefined,
        subject: subject.trim(),
        text_body: body,
        reply_to_msg_id: replyToMsgId || undefined,
        forward_from_msg_id: forwardFromMsgId || undefined,
        attachments: atts.length > 0 ? atts : undefined,
      });

      if (draftTimerRef.current) {
        clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
      }
      loadGenRef.current += 1;
      hydratingFilesRef.current = false;
      expectedHydratingCountRef.current = 0;
      pendingSaveRef.current = false;
      isDirtyRef.current = false;
      try {
        localStorage.removeItem(draftStorageKey);
      } catch {
        // ignore
      }
      void defaultDraftAttachmentStore.removeFiles(draftStorageKey);
      prevSavedFilesRef.current = [];
      setRestoredDraft(false);
      onSent(sent);
      onClose();
    } catch (err: unknown) {
      setErrMsg(
        err instanceof Error
          ? err.message
          : tr('发送邮件失败', 'Failed to send email')
      );
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitMail();
  };

  const modalTitle =
    mode === 'reply'
      ? tr('回复邮件', 'Reply')
      : mode === 'reply_all'
      ? tr('回复全部', 'Reply All')
      : mode === 'forward'
      ? tr('转发邮件', 'Forward')
      : tr('撰写新邮件', 'New Message');

  const modeIcon =
    mode === 'reply' ? (
      <Reply className="w-4 h-4 text-blue-600 dark:text-tg-accent-soft" />
    ) : mode === 'reply_all' ? (
      <ReplyAll className="w-4 h-4 text-blue-600 dark:text-tg-accent-soft" />
    ) : mode === 'forward' ? (
      <Forward className="w-4 h-4 text-blue-600 dark:text-tg-accent-soft" />
    ) : (
      <Send className="w-3.5 h-3.5 text-blue-600 dark:text-tg-accent-soft" />
    );

  const nonInlineForwarded = (forwardedAttachmentsHint || []).filter(
    (a) => !a.is_inline
  );

  const hasFileDrag = (dt: React.DragEvent['dataTransfer']) =>
    Array.from(dt?.types || []).includes('Files');

  return (
    <div
      data-mh-modal-open="1"
      onClick={handleRequestClose}
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        onPaste={(e) => {
          const pastedImages = extractClipboardImageFiles(e.clipboardData);
          if (pastedImages.length === 0) return;
          const plainText = e.clipboardData?.getData('text/plain') || '';
          const target = e.target as HTMLElement | null;
          const isBodyArea = target === bodyTextareaRef.current;
          // 单行输入框粘贴富文本（如 Excel 复制邮箱附带单元格位图）时仅保留纯文本，不误挂位图；
          // 纯截图/图片（无 text/plain）在弹窗任意焦点位置按 ⌘V 均直接添加为附件。
          if (plainText.trim() && !isBodyArea) {
            return;
          }
          if (!plainText) {
            e.preventDefault();
          }
          updateAttachments((prev) =>
            deduplicateAttachmentFiles(prev, pastedImages)
          );
        }}
        onDragEnter={(e) => {
          if (!hasFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          dragDepthRef.current += 1;
          setIsDraggingFiles(true);
        }}
        onDragOver={(e) => {
          if (!hasFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          if (!isDraggingFiles) setIsDraggingFiles(true);
        }}
        onDragLeave={(e) => {
          if (!hasFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) {
            setIsDraggingFiles(false);
          }
        }}
        onDrop={(e) => {
          if (!hasFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          dragDepthRef.current = 0;
          setIsDraggingFiles(false);
          const dropped = Array.from(e.dataTransfer.files || []);
          if (dropped.length > 0) {
            updateAttachments((prev) =>
              deduplicateAttachmentFiles(prev, dropped)
            );
          }
        }}
        className={`relative w-full max-w-xl rounded-2xl bg-white dark:bg-tg-panel border shadow-2xl overflow-hidden flex flex-col max-h-[90vh] transition-all tg-pop-in ${
          isDraggingFiles
            ? 'border-dashed border-2 border-blue-500 ring-4 ring-blue-500/15'
            : 'border-slate-200 dark:border-tg-elevated'
        }`}
      >
        {isDraggingFiles && (
          <div className="pointer-events-none absolute inset-2 z-20 rounded-xl bg-blue-500/8 dark:bg-blue-400/12 border-2 border-dashed border-blue-500/60 flex items-center justify-center backdrop-blur-[1px]">
            <div className="px-4 py-2 rounded-full bg-white/95 dark:bg-slate-900/95 shadow-lg border border-blue-200 dark:border-blue-800 flex items-center gap-2 text-xs font-semibold text-blue-600 dark:text-blue-300">
              <Upload className="w-4 h-4" />
              <span>{tr('松开鼠标添加为邮件附件', 'Drop files to attach')}</span>
            </div>
          </div>
        )}

        {/* 顶栏标题 + 草稿恢复温和提示 */}
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-tg-border flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {modeIcon}
            <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
              {modalTitle}
            </span>
            {restoredDraft && (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/50 border border-amber-200/80 dark:border-amber-800/60 text-[11px] text-amber-700 dark:text-amber-300">
                <span>{tr('已恢复草稿', 'Draft restored')}</span>
                <span>·</span>
                <button
                  type="button"
                  onClick={clearSavedDraft}
                  className="font-semibold underline hover:text-amber-900 dark:hover:text-amber-100 cursor-pointer"
                >
                  {tr('清空', 'Clear')}
                </button>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={handleRequestClose}
            title={tr('关闭 (Esc)', 'Close (Esc)')}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-white dark:hover:bg-tg-hover cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 紧凑信头输入区 */}
        <div className="px-5 pt-3 pb-4 overflow-y-auto space-y-2.5 text-xs flex-1">
          {/* 发件身份 */}
          <div className="flex items-center gap-2.5 pb-2 border-b border-slate-100 dark:border-tg-border">
            <span className="w-12 shrink-0 text-slate-400 dark:text-tg-muted font-medium">
              {tr('发件人', 'From')}
            </span>
            <select
              value={fromAccountId}
              onChange={(e) => {
                markDirty();
                setFromAccountId(Number(e.target.value));
              }}
              className="flex-1 min-w-0 py-1 bg-transparent text-slate-900 dark:text-white font-medium outline-none cursor-pointer"
            >
              {accounts.map((acc) => (
                <option
                  key={acc.id}
                  value={acc.id}
                  className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                >
                  {acc.display_name
                    ? `${acc.display_name} (${acc.email})`
                    : acc.email}
                </option>
              ))}
            </select>
          </div>

          {/* 收件人 To + 按需展开 Cc / Bcc */}
          <div className="flex items-center gap-2.5 pb-2 border-b border-slate-100 dark:border-tg-border">
            <span className="w-12 shrink-0 text-slate-400 dark:text-tg-muted font-medium">
              {tr('收件人', 'To')}
            </span>
            <input
              ref={toInputRef}
              type="text"
              required
              value={to}
              onChange={(e) => {
                markDirty();
                setTo(e.target.value);
              }}
              placeholder={tr(
                'friend@example.com（多个地址用逗号分隔）',
                'friend@example.com (comma-separated)'
              )}
              className="flex-1 min-w-0 py-1 bg-transparent text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-tg-faint outline-none"
            />
            {(!showCc || !showBcc) && (
              <div className="flex items-center gap-1.5 shrink-0">
                {!showCc && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowCc(true);
                      window.setTimeout(() => ccInputRef.current?.focus(), 15);
                    }}
                    className="px-1.5 py-0.5 rounded text-[11px] font-medium text-slate-400 hover:text-slate-800 hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover transition-colors cursor-pointer"
                  >
                    Cc
                  </button>
                )}
                {!showBcc && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowBcc(true);
                      window.setTimeout(() => bccInputRef.current?.focus(), 15);
                    }}
                    className="px-1.5 py-0.5 rounded text-[11px] font-medium text-slate-400 hover:text-slate-800 hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover transition-colors cursor-pointer"
                  >
                    Bcc
                  </button>
                )}
              </div>
            )}
          </div>

          {/* 按需展开：抄送 Cc */}
          {showCc && (
            <div className="flex items-center gap-2.5 pb-2 border-b border-slate-100 dark:border-tg-border">
              <span className="w-12 shrink-0 text-slate-400 dark:text-tg-muted font-medium">
                {tr('抄送', 'Cc')}
              </span>
              <input
                ref={ccInputRef}
                type="text"
                value={cc}
                onChange={(e) => {
                  markDirty();
                  setCc(e.target.value);
                }}
                placeholder={tr('抄送邮箱地址...', 'Cc recipients...')}
                className="flex-1 min-w-0 py-1 bg-transparent text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-tg-faint outline-none"
              />
              {!cc.trim() && (
                <button
                  type="button"
                  onClick={() => setShowCc(false)}
                  title={tr('收起抄送', 'Hide Cc')}
                  className="p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {/* 按需展开：密送 Bcc */}
          {showBcc && (
            <div className="flex items-center gap-2.5 pb-2 border-b border-slate-100 dark:border-tg-border">
              <span className="w-12 shrink-0 text-slate-400 dark:text-tg-muted font-medium">
                {tr('密送', 'Bcc')}
              </span>
              <input
                ref={bccInputRef}
                type="text"
                value={bcc}
                onChange={(e) => {
                  markDirty();
                  setBcc(e.target.value);
                }}
                placeholder={tr('密送邮箱地址...', 'Bcc recipients...')}
                className="flex-1 min-w-0 py-1 bg-transparent text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-tg-faint outline-none"
              />
              {!bcc.trim() && (
                <button
                  type="button"
                  onClick={() => setShowBcc(false)}
                  title={tr('收起密送', 'Hide Bcc')}
                  className="p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {/* 主题 Subject */}
          <div className="flex items-center gap-2.5 pb-2 border-b border-slate-100 dark:border-tg-border">
            <span className="w-12 shrink-0 text-slate-400 dark:text-tg-muted font-medium">
              {tr('主题', 'Subject')}
            </span>
            <input
              type="text"
              value={subject}
              onChange={(e) => {
                markDirty();
                setSubject(e.target.value);
              }}
              placeholder={tr(
                '输入主题（留空自动摘取正文首句）',
                'Subject (optional, defaults to first sentence)'
              )}
              className="flex-1 min-w-0 py-1 bg-transparent text-slate-900 dark:text-white font-medium placeholder:font-normal placeholder:text-slate-400 dark:placeholder:text-tg-faint outline-none"
            />
          </div>

          {/* 正文输入区（支持粘贴截图加附件 + ⌘Enter 发送） */}
          <div className="pt-1">
            <textarea
              ref={bodyTextareaRef}
              rows={8}
              value={body}
              onChange={(e) => {
                markDirty();
                setBody(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && to.trim()) {
                  e.preventDefault();
                  void submitMail();
                }
              }}
              placeholder={tr(
                '输入邮件正文...（支持 ⌘V 直接粘贴截图、拖拽文件上传附件，⌘+Enter 发送）',
                'Write your message... (Paste screenshots with ⌘V, drag & drop files, ⌘+Enter to send)'
              )}
              className="w-full min-h-[168px] py-1.5 bg-transparent text-[13px] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-tg-faint outline-none resize-y leading-relaxed"
            />
          </div>

          {/* 转发原信附件自动复用提示 + 本地新增附件列表 */}
          {( (mode === 'forward' && nonInlineForwarded.length > 0) ||
            files.length > 0 ) && (
            <div className="pt-1 flex flex-wrap gap-1.5">
              {mode === 'forward' && nonInlineForwarded.length > 0 && (
                <span
                  title={nonInlineForwarded.map((a) => a.filename).join(', ')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/45 border border-blue-200/80 dark:border-blue-800/60 text-blue-700 dark:text-blue-300 text-[11px] font-medium"
                >
                  <Paperclip className="w-3 h-3 shrink-0" />
                  <span>
                    {tr(
                      `将自动附带原信 ${nonInlineForwarded.length} 个附件`,
                      `Will auto-attach ${nonInlineForwarded.length} original file(s)`
                    )}
                  </span>
                </span>
              )}

              {files.map((f, idx) => (
                <span
                  key={`${f.name}-${idx}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-tg-input border border-slate-200/70 dark:border-tg-border text-slate-700 dark:text-slate-200"
                >
                  <Paperclip className="w-3 h-3 text-blue-600 dark:text-tg-accent-soft shrink-0" />
                  <span className="max-w-[160px] truncate">{f.name}</span>
                  <span className="text-[10px] text-slate-400">
                    ({formatTGBytes(f.size)})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      updateAttachments((prev) =>
                        prev.filter((_, i) => i !== idx)
                      )
                    }
                    title={tr('移除附件', 'Remove attachment')}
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

        {/* 底栏动作 */}
        <div className="px-5 py-3 bg-slate-50/90 dark:bg-tg-canvas-deep border-t border-slate-100 dark:border-tg-border flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const picked = Array.from(e.target.files || []);
                if (picked.length > 0) {
                  updateAttachments((prev) =>
                    deduplicateAttachmentFiles(prev, picked)
                  );
                }
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title={tr('添加文件或直接粘贴截图 (⌘V)', 'Attach files or paste screenshots (⌘V)')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-slate-600 dark:text-tg-muted hover:bg-slate-200/70 dark:hover:bg-tg-hover transition-colors cursor-pointer"
            >
              <Paperclip className="w-3.5 h-3.5" />
              <span>{tr('添加附件', 'Attach')}</span>
            </button>
            <span className="hidden sm:inline text-[11px] text-slate-400 dark:text-tg-subtle">
              {tr(
                '已发邮件将自动同步至邮箱「已发送」',
                'Auto-synced to remote Sent folder'
              )}
            </span>
          </div>

          <button
            type="submit"
            disabled={sending}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 dark:bg-tg-accent dark:hover:bg-tg-accent-hover text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer disabled:opacity-60"
          >
            {sending ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>
              {sending
                ? tr('发送中...', 'Sending...')
                : tr('发送 (⌘↵)', 'Send (⌘↵)')}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
};
