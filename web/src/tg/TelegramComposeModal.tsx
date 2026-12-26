import React, { useEffect, useRef, useState } from 'react';
import {
  Forward,
  Loader2,
  Paperclip,
  Reply,
  ReplyAll,
  Send,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  api,
  type Account,
  type Attachment,
  type MessageSummary,
  type OutboxItemSummary,
  type OutgoingAttachmentInput,
  type SendMailPayload,
} from '../api/client';
import { ComposeAttachmentStrip } from '../components/ComposeAttachmentStrip';
import {
  FeedbackDiagnosticControl,
  isDiagnosticLogFile,
} from '../components/FeedbackDiagnosticControl';
import {
  FeedbackVersionPicker,
  useFeedbackVersionState,
} from '../components/FeedbackVersionPicker';
import { IS_LITE_EDITION } from '../edition';
import { useModalPresence, useRetainedValue } from '../hooks/useAnimeMotion';
import { trStatic, useI18n } from '../i18n';
import {
  runComposeSentFlight,
  triggerMicroFeedback,
  type CancellableMotionHandle,
} from '../utils/animeMotion';
import { extractClipboardImageFiles } from '../utils/composeAttachments';
import {
  MAX_OUTGOING_ATTACHMENT_BYTES,
  MAX_OUTGOING_ATTACHMENT_COUNT,
  resolveClipboardFilePaste,
  validateOutgoingAttachmentAddition,
} from '../utils/clipboardFiles';
import {
  deduplicateAttachmentFiles,
  defaultDraftAttachmentStore,
} from '../utils/composeDraftStore';
import {
  applyIdentitySignatureToBody,
  buildComposePresetFromDetail,
  canMessageReplyAll,
  extractEmailAddresses,
  resolveComposeSubjectDefaults,
  resolveComposeSubmitReplyToMsgId,
  type ComposeMode,
  type ComposePresetState,
} from '../utils/mailReply';
import {
  applyFeedbackVersionToOutgoing,
  isOfficialFeedbackEmail,
  type FeedbackVersionSelection,
} from '../utils/officialFeedback';
import { formatTGBytes } from './tgUtils';

export {
  buildComposePresetFromDetail,
  canMessageReplyAll,
  extractClipboardImageFiles,
  extractEmailAddresses,
  type ComposeMode,
  type ComposePresetState,
};

export interface ComposeUndoSnapshot {
  mode: ComposeMode;
  accountId: number;
  identityId: number;
  fromEmail: string;
  fromName: string;
  replyTo: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  files: File[];
  replyToMsgId?: number;
  forwardFromMsgId?: number;
  forwardedAttachmentsHint?: Attachment[];
}

export interface TelegramComposeModalProps {
  open: boolean;
  accounts: Account[];
  mode?: ComposeMode;
  defaultAccountId?: number;
  defaultTo?: string;
  initialCc?: string;
  initialSubject?: string;
  fallbackSubject?: string;
  initialBody?: string;
  initialFiles?: File[];
  initialFeedbackVersion?: FeedbackVersionSelection | null;
  replyToMsgId?: number;
  forwardFromMsgId?: number;
  forwardedAttachmentsHint?: Attachment[];
  defaultIdentityId?: number;
  defaultFromEmail?: string;
  defaultFromName?: string;
  defaultReplyTo?: string;
  onClose: () => void;
  onSent: (sent: MessageSummary) => void;
  onQueued?: (queued: OutboxItemSummary, snapshot: ComposeUndoSnapshot) => void;
  restoredUndoSnapshot?: ComposeUndoSnapshot | null;
}

export interface ComposeSenderOption {
  key: string;
  accountId: number;
  identityId: number;
  email: string;
  name: string;
  replyTo: string;
  signature: string;
  isCatchallDynamic?: boolean;
}

export interface ComposeDynamicCatchall {
  accountId: number;
  email: string;
  name: string;
  replyTo?: string;
  signature?: string;
}

export interface ComposeSenderPreset {
  accountId?: number;
  identityId?: number;
  fromEmail?: string;
  fromName?: string;
  replyTo?: string;
  senderKey?: string;
}

export interface ComposeSenderResolution {
  option: ComposeSenderOption;
  dynamic: ComposeDynamicCatchall | null;
}

function normalizeCatchallDomain(raw?: string | null): string {
  return (raw || '').trim().toLowerCase().replace(/^@+/, '');
}

export function buildComposeSenderOptions(
  accounts: Account[],
  dynamicCatchall?: ComposeDynamicCatchall | null
): ComposeSenderOption[] {
  const options: ComposeSenderOption[] = [];
  for (const acc of accounts) {
    const emailValue = (acc.email || '').trim();
    options.push({
      key: `main:${acc.id}`,
      accountId: acc.id,
      identityId: 0,
      email: emailValue,
      name: (acc.display_name || '').trim(),
      replyTo: '',
      signature: acc.default_signature || '',
    });
    for (const ident of acc.identities || []) {
      options.push({
        key: `identity:${acc.id}:${ident.id}`,
        accountId: acc.id,
        identityId: ident.id,
        email: (ident.email || '').trim(),
        name: (ident.display_name || acc.display_name || '').trim(),
        replyTo: (ident.reply_to || '').trim(),
        signature: ident.signature || '',
      });
    }
  }
  if (dynamicCatchall && dynamicCatchall.accountId > 0 && dynamicCatchall.email.trim()) {
    const emailValue = dynamicCatchall.email.trim();
    const emailLower = emailValue.toLowerCase();
    const acc = accounts.find((a) => a.id === dynamicCatchall.accountId);
    const exists = options.some(
      (o) => o.accountId === dynamicCatchall.accountId && o.email.toLowerCase() === emailLower
    );
    if (!exists && acc) {
      options.push({
        key: `dynamic:${dynamicCatchall.accountId}:${emailLower}`,
        accountId: dynamicCatchall.accountId,
        identityId: 0,
        email: emailValue,
        name: (dynamicCatchall.name || acc.display_name || '').trim(),
        replyTo: (dynamicCatchall.replyTo || '').trim(),
        signature:
          dynamicCatchall.signature !== undefined
            ? dynamicCatchall.signature
            : acc.default_signature || '',
        isCatchallDynamic: true,
      });
    }
  }
  return options;
}

export function formatComposeSenderOptionLabel(
  option: ComposeSenderOption,
  accounts: Account[],
  tr: (zh: string, en: string) => string
): string {
  const emailValue = (option.email || '').trim();
  const nameValue = (option.name || '').trim();
  const base =
    nameValue && nameValue.toLowerCase() !== emailValue.toLowerCase()
      ? `${nameValue} (${emailValue})`
      : emailValue;
  if (option.isCatchallDynamic) {
    return tr(`${base} · Catch-All 动态地址`, `${base} · Catch-All dynamic`);
  }
  if (option.identityId > 0) {
    const owner = accounts.find((a) => a.id === option.accountId);
    const ownerEmail = (owner?.email || '').trim();
    if (ownerEmail) {
      return tr(
        `${base} · 别名（${ownerEmail}）`,
        `${base} · alias (${ownerEmail})`
      );
    }
    return tr(`${base} · 别名`, `${base} · alias`);
  }
  return base;
}

export function resolveComposeSenderOption(
  accounts: Account[],
  preset: ComposeSenderPreset
): ComposeSenderResolution | null {
  if (accounts.length === 0) return null;
  const baseOptions = buildComposeSenderOptions(accounts);
  const preferredAccountId = preset.accountId;
  const preferAccount = (list: ComposeSenderOption[]): ComposeSenderOption | null => {
    const matching = preferredAccountId
      ? list.filter((o) => o.accountId === preferredAccountId)
      : [];
    if (matching.length > 0) return matching[0];
    return list[0] || null;
  };

  if (preset.senderKey) {
    const exact = baseOptions.find((o) => o.key === preset.senderKey);
    if (exact) {
      return {
        option: {
          ...exact,
          name: preset.fromName ? preset.fromName.trim() : exact.name,
          replyTo: preset.replyTo ? preset.replyTo.trim() : exact.replyTo,
        },
        dynamic: null,
      };
    }
  }

  if (preset.identityId && preset.identityId > 0) {
    const byId = baseOptions.filter((o) => o.identityId === preset.identityId);
    const chosen = preferAccount(byId);
    if (chosen) {
      return {
        option: {
          ...chosen,
          name: preset.fromName ? preset.fromName.trim() : chosen.name,
          replyTo: preset.replyTo ? preset.replyTo.trim() : chosen.replyTo,
        },
        dynamic: null,
      };
    }
  }

  const presetEmail = (preset.fromEmail || '').trim();
  if (presetEmail) {
    const emailLower = presetEmail.toLowerCase();
    const matches = baseOptions.filter((o) => o.email.toLowerCase() === emailLower);
    const chosen = preferAccount(matches);
    if (chosen) {
      return {
        option: {
          ...chosen,
          name: preset.fromName ? preset.fromName.trim() : chosen.name,
          replyTo: preset.replyTo ? preset.replyTo.trim() : chosen.replyTo,
        },
        dynamic: null,
      };
    }
    const at = emailLower.lastIndexOf('@');
    const domain = at >= 0 ? emailLower.slice(at + 1) : '';
    if (domain) {
      const catchallAccounts = accounts.filter(
        (a) => normalizeCatchallDomain(a.catchall_domain) === domain
      );
      const ordered = preferredAccountId
        ? [
            ...catchallAccounts.filter((a) => a.id === preferredAccountId),
            ...catchallAccounts.filter((a) => a.id !== preferredAccountId),
          ]
        : catchallAccounts;
      const acc = ordered[0];
      if (acc) {
        const dynamic: ComposeDynamicCatchall = {
          accountId: acc.id,
          email: presetEmail,
          name: (preset.fromName || acc.display_name || presetEmail).trim(),
          replyTo: (preset.replyTo || '').trim(),
          signature: acc.default_signature || '',
        };
        const opts = buildComposeSenderOptions(accounts, dynamic);
        const option = opts.find((o) => o.isCatchallDynamic);
        if (option) {
          return { option, dynamic };
        }
      }
    }
  }

  const accountId = preferredAccountId || accounts[0]?.id;
  const accountOptions = baseOptions.filter((o) => o.accountId === accountId);
  if (accountOptions.length > 0) {
    const acc = accounts.find((a) => a.id === accountId);
    const defaultIdentity = (acc?.identities || []).find((ident) => ident.is_default);
    const chosen =
      (defaultIdentity &&
        accountOptions.find((o) => o.identityId === defaultIdentity.id)) ||
      accountOptions[0];
    if (chosen) {
      return { option: chosen, dynamic: null };
    }
  }
  return null;
}

interface StoredComposeDraft {
  mode: ComposeMode;
  accountId?: number;
  senderKey?: string;
  identityId?: number;
  fromEmail?: string;
  fromName?: string;
  replyTo?: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  attachmentCount?: number;
  feedbackVersion?: FeedbackVersionSelection;
  updatedAt: number;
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
  fallbackSubject = '',
  initialBody = '',
  initialFiles,
  initialFeedbackVersion = null,
  replyToMsgId,
  forwardFromMsgId,
  forwardedAttachmentsHint,
  defaultIdentityId,
  defaultFromEmail,
  defaultFromName,
  defaultReplyTo,
  onClose,
  onSent,
  onQueued,
  restoredUndoSnapshot = null,
}) => {
  const { tr } = useI18n();
  const [sentJustFlew, setSentJustFlew] = useState(false);
  const { mounted, backdropRef, panelRef } = useModalPresence<
    HTMLDivElement,
    HTMLFormElement
  >(!IS_LITE_EDITION && open, {
    exitDurationMs: sentJustFlew ? 0 : 150,
  });
  const [fromAccountId, setFromAccountId] = useState<number>(0);
  const [selectedIdentityId, setSelectedIdentityId] = useState<number>(0);
  const [customFromEmail, setCustomFromEmail] = useState('');
  const [fromEmail, setFromEmail] = useState('');
  const [fromName, setFromName] = useState('');
  const [replyTo, setReplyTo] = useState('');
  const [appliedSignature, setAppliedSignature] = useState('');
  const [dynamicCatchall, setDynamicCatchall] = useState<ComposeDynamicCatchall | null>(
    null
  );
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
  const [scheduleChoice, setScheduleChoice] = useState<
    'now' | '30m' | '1h' | 'tomorrow9' | 'custom'
  >('now');
  const [customSchedule, setCustomSchedule] = useState('');
  const retainedErrMsg = useRetainedValue(errMsg || null);
  const feedbackVersionState = useFeedbackVersionState(initialFeedbackVersion);
  const isFeedbackRecipient = extractEmailAddresses(to).some((addr) =>
    isOfficialFeedbackEmail(addr)
  );
  const {
    initialInputSubject,
    fallbackSubject: resolvedFallbackSubject,
  } = resolveComposeSubjectDefaults({
    mode,
    initialSubject,
    fallbackSubject,
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toInputRef = useRef<HTMLInputElement | null>(null);
  const ccInputRef = useRef<HTMLInputElement | null>(null);
  const bccInputRef = useRef<HTMLInputElement | null>(null);
  const subjectInputRef = useRef<HTMLInputElement | null>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const sendBtnRef = useRef<HTMLButtonElement | null>(null);
  const flightHandleRef = useRef<CancellableMotionHandle | null>(null);
  const sentFlyingRef = useRef(false);
  const wasOpenRef = useRef(false);
  const isDirtyRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const loadGenRef = useRef(0);
  const hydratingFilesRef = useRef(false);
  const expectedHydratingCountRef = useRef(0);
  const prevSavedFilesRef = useRef<File[]>(files);
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragDepthRef = useRef(0);
  const sendingRef = useRef(false);
  const senderTouchedRef = useRef(false);
  const appliedSignatureRef = useRef(appliedSignature);
  appliedSignatureRef.current = appliedSignature;

  const senderOptions = buildComposeSenderOptions(accounts, dynamicCatchall);
  const selectedSenderKey = selectedIdentityId > 0
    ? (() => {
        const activeAcc = accounts.find((a) => a.id === fromAccountId);
        return (activeAcc?.identities || []).some((ident) => ident.id === selectedIdentityId)
          ? `identity:${fromAccountId}:${selectedIdentityId}`
          : '';
      })()
    : customFromEmail
    ? `dynamic:${fromAccountId}:${customFromEmail.trim().toLowerCase()}`
    : `main:${fromAccountId}`;
  const selectedSenderOption =
    senderOptions.find((o) => o.key === selectedSenderKey) ||
    senderOptions.find((o) => o.accountId === fromAccountId && o.email.toLowerCase() === fromEmail.trim().toLowerCase()) ||
    null;

  const normalizeSignatureForState = (raw?: string | null) =>
    (raw || '').replace(/\r\n/g, '\n').trim();

  const applyResolvedSender = (
    res: ComposeSenderResolution | null,
    fallbackAccountId: number
  ): ComposeSenderOption | null => {
    if (!res) {
      setFromAccountId(fallbackAccountId);
      setSelectedIdentityId(0);
      setCustomFromEmail('');
      setDynamicCatchall(null);
      setFromEmail('');
      setFromName('');
      setReplyTo('');
      return null;
    }
    const opt = res.option;
    setFromAccountId(opt.accountId);
    setSelectedIdentityId(opt.identityId > 0 ? opt.identityId : 0);
    if (res.dynamic) {
      setDynamicCatchall(res.dynamic);
      setCustomFromEmail(opt.email);
    } else {
      setDynamicCatchall(null);
      setCustomFromEmail('');
    }
    setFromEmail(opt.email);
    setFromName(opt.name);
    setReplyTo(opt.replyTo);
    return opt;
  };

  const draftStorageKey = getComposeDraftStorageKey(
    replyToMsgId,
    forwardFromMsgId,
    defaultTo
  );

  const latestDraftStateRef = useRef({
    mode,
    fromAccountId,
    selectedIdentityId,
    customFromEmail,
    fromEmail,
    fromName,
    replyTo,
    to,
    cc,
    bcc,
    subject,
    body,
    files,
    draftStorageKey,
    feedbackVersion: feedbackVersionState.selection,
    feedbackVersionCustomized: feedbackVersionState.isCustomized,
    isFeedbackRecipient,
  });
  latestDraftStateRef.current = {
    mode,
    fromAccountId,
    selectedIdentityId,
    customFromEmail,
    fromEmail,
    fromName,
    replyTo,
    to,
    cc,
    bcc,
    subject,
    body,
    files,
    draftStorageKey,
    feedbackVersion: feedbackVersionState.selection,
    feedbackVersionCustomized: feedbackVersionState.isCustomized,
    isFeedbackRecipient,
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
          senderKey: snap.selectedIdentityId > 0
            ? `identity:${snap.fromAccountId}:${snap.selectedIdentityId}`
            : snap.customFromEmail
            ? `dynamic:${snap.fromAccountId}:${snap.customFromEmail.trim().toLowerCase()}`
            : `main:${snap.fromAccountId}`,
          identityId: snap.selectedIdentityId > 0 ? snap.selectedIdentityId : undefined,
          fromEmail: snap.fromEmail || undefined,
          fromName: snap.fromName || undefined,
          replyTo: snap.replyTo || undefined,
          to: snap.to,
          cc: snap.cc,
          bcc: snap.bcc,
          subject: snap.subject,
          body: snap.body,
          attachmentCount: effectiveAttachmentCount,
          feedbackVersion:
            snap.isFeedbackRecipient && snap.feedbackVersionCustomized
              ? snap.feedbackVersion
              : undefined,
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
      flightHandleRef.current?.cancel();
      flightHandleRef.current = null;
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
      flightHandleRef.current?.cancel();
      flightHandleRef.current = null;
      sentFlyingRef.current = false;
      senderTouchedRef.current = false;
      setSentJustFlew(false);
      // 每次重新打开写信弹窗都复位定时发送选项，避免上一封的定时设置泄漏到普通发信
      setScheduleChoice('now');
      setCustomSchedule('');
      if (panelRef.current) panelRef.current.style.opacity = '';
      if (backdropRef.current) {
        backdropRef.current.style.opacity = '';
        backdropRef.current.style.pointerEvents = '';
      }
      const myGen = ++loadGenRef.current;
      if (restoredUndoSnapshot) {
        const snap = restoredUndoSnapshot;
        const resolvedSender = resolveComposeSenderOption(accounts, {
          accountId: snap.accountId,
          identityId: snap.identityId > 0 ? snap.identityId : undefined,
          fromEmail: snap.fromEmail || undefined,
          fromName: snap.fromName || undefined,
          replyTo: snap.replyTo || undefined,
        });
        const restoredOpt = applyResolvedSender(resolvedSender, snap.accountId);
        const restoredSig = normalizeSignatureForState(restoredOpt?.signature);
        appliedSignatureRef.current = restoredSig;
        setAppliedSignature(restoredSig);
        setFromAccountId(snap.accountId);
        setSelectedIdentityId(snap.identityId > 0 ? snap.identityId : 0);
        setFromEmail(snap.fromEmail);
        setFromName(snap.fromName);
        setReplyTo(snap.replyTo);
        setTo(snap.to);
        setCc(snap.cc);
        setBcc(snap.bcc);
        setShowCc(Boolean(snap.cc.trim()));
        setShowBcc(Boolean(snap.bcc.trim()));
        setSubject(snap.subject);
        setBody(snap.body);
        const snapFiles = [...snap.files];
        prevSavedFilesRef.current = snapFiles;
        setFiles(snapFiles);
        latestDraftStateRef.current = {
          ...latestDraftStateRef.current,
          mode: snap.mode,
          fromAccountId: snap.accountId,
          selectedIdentityId: snap.identityId,
          fromEmail: snap.fromEmail,
          fromName: snap.fromName,
          replyTo: snap.replyTo,
          to: snap.to,
          cc: snap.cc,
          bcc: snap.bcc,
          subject: snap.subject,
          body: snap.body,
          files: snapFiles,
        };
        isDirtyRef.current = true;
        pendingSaveRef.current = true;
        hydratingFilesRef.current = false;
        expectedHydratingCountRef.current = 0;
        setRestoredDraft(true);
        setErrMsg('');
        setScheduleChoice('now');
        setCustomSchedule('');
        return;
      }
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
        !forwardFromMsgId &&
        Boolean(
          initialBody.trim() ||
            initialInputSubject.trim() ||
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

        const targetAccId =
          hasExplicitInlineDraft && defaultAccountId ? preferred : draftAccId;
        const draftHasSender = Boolean(
          loadedDraft.senderKey ||
            (loadedDraft.identityId && loadedDraft.identityId > 0) ||
            (loadedDraft.fromEmail || '').trim()
        );
        const restoredSender = resolveComposeSenderOption(
          accounts,
          draftHasSender && !hasExplicitInlineDraft
            ? {
                accountId: draftAccId,
                senderKey: loadedDraft.senderKey,
                identityId: loadedDraft.identityId,
                fromEmail: loadedDraft.fromEmail,
                fromName: loadedDraft.fromName,
                replyTo: loadedDraft.replyTo,
              }
            : {
                accountId: preferred,
                identityId: defaultIdentityId,
                fromEmail: defaultFromEmail,
                fromName: defaultFromName,
                replyTo: defaultReplyTo,
              }
        );
        const restoredOpt = applyResolvedSender(restoredSender, targetAccId);
        const restoredSig = normalizeSignatureForState(restoredOpt?.signature);
        appliedSignatureRef.current = restoredSig;
        setAppliedSignature(restoredSig);
        setTo(resolvedTo);
        setCc(loadedDraft.cc || '');
        setBcc(loadedDraft.bcc || '');
        setShowCc(Boolean(loadedDraft.cc?.trim() || initialCc.trim()));
        setShowBcc(Boolean(loadedDraft.bcc?.trim()));
        setSubject(
          hasExplicitInlineDraft
            ? initialInputSubject.trim()
              ? initialInputSubject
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
        feedbackVersionState.applyExternalSelection(
          initialFeedbackVersion ?? loadedDraft.feedbackVersion ?? null
        );
        setRestoredDraft(!hasExplicitInlineDraft);
      } else {
        const initialSender = resolveComposeSenderOption(accounts, {
          accountId: preferred,
          identityId: defaultIdentityId,
          fromEmail: defaultFromEmail,
          fromName: defaultFromName,
          replyTo: defaultReplyTo,
        });
        const initialOpt = applyResolvedSender(initialSender, preferred);
        const initialSig = normalizeSignatureForState(initialOpt?.signature);
        appliedSignatureRef.current = initialSig;
        setAppliedSignature(initialSig);
        setTo(defaultTo);
        setCc(initialCc);
        setBcc('');
        setShowCc(Boolean(initialCc.trim()));
        setShowBcc(false);
        setSubject(initialInputSubject);
        setBody(
          initialSig
            ? applyIdentitySignatureToBody(initialBody, initialSig, '')
            : initialBody
        );
        feedbackVersionState.applyExternalSelection(
          initialFeedbackVersion ?? null
        );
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

      const resolvedInitialSubj = loadedDraft
        ? hasExplicitInlineDraft
          ? initialInputSubject.trim()
            ? initialInputSubject
            : loadedDraft.subject || ''
          : loadedDraft.subject || ''
        : initialInputSubject;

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
        } else if (!resolvedInitialSubj.trim() && !resolvedFallbackSubject) {
          subjectInputRef.current?.focus();
        } else {
          bodyTextareaRef.current?.focus();
        }
      }, 25);
    } else if (
      preferred > 0 &&
      (fromAccountId === 0 || !accounts.some((a) => a.id === fromAccountId))
    ) {
      // 原发件账号已被删除/停用：回退到首选账号时同步复位其身份与发件地址，避免残留旧账号的 identity/邮箱
      const fallbackAcc = accounts.find((a) => a.id === preferred);
      const fallbackMain = senderOptions.find(
        (o) => o.key === `main:${preferred}` && o.accountId === preferred
      );
      setFromAccountId(preferred);
      setSelectedIdentityId(0);
      setCustomFromEmail('');
      setDynamicCatchall(null);
      setFromEmail(fallbackMain?.email || fallbackAcc?.email || '');
      setFromName(fallbackMain?.name || fallbackAcc?.display_name || '');
      setReplyTo(fallbackMain?.replyTo || '');
    }
  }, [
    open,
    mode,
    defaultAccountId,
    defaultTo,
    initialCc,
    initialInputSubject,
    resolvedFallbackSubject,
    initialBody,
    initialFiles,
    initialFeedbackVersion,
    replyToMsgId,
    forwardFromMsgId,
    draftStorageKey,
    accounts,
    fromAccountId,
    restoredUndoSnapshot,
    feedbackVersionState.applyExternalSelection,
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
    feedbackVersionState.selection,
  ]);

  // 支持 Esc 关闭写信窗（严格守卫 IME 输入法，并在关闭前强制落盘草稿）
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape' && !sending && !sentFlyingRef.current) {
        ev.preventDefault();
        ev.stopPropagation();
        flushPendingDraftSaveRef.current();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, sending, onClose]);

  // 收件人切离官方反馈邮箱时自动移除已挂载的诊断日志附件，防止误发给第三方联系人
  useEffect(() => {
    if (!open || isFeedbackRecipient) return;
    if (!files.some(isDiagnosticLogFile)) return;
    updateAttachments((prev) => prev.filter((f) => !isDiagnosticLogFile(f)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isFeedbackRecipient, files]);

  if (IS_LITE_EDITION || !mounted || (sentJustFlew && !open)) return null;

  const handleRequestClose = () => {
    if (sending || sentFlyingRef.current) return;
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
    setSubject(initialInputSubject);
    setBody(initialBody);
    feedbackVersionState.resetToDetected();
  };

  const markDirty = () => {
    isDirtyRef.current = true;
    pendingSaveRef.current = true;
  };

  const handleSenderSelectChange = (nextKey: string) => {
    const chosen = senderOptions.find((o) => o.key === nextKey);
    if (!chosen) return;
    senderTouchedRef.current = true;
    markDirty();
    setFromAccountId(chosen.accountId);
    setSelectedIdentityId(chosen.identityId > 0 ? chosen.identityId : 0);
    if (chosen.isCatchallDynamic) {
      setDynamicCatchall({
        accountId: chosen.accountId,
        email: chosen.email,
        name: chosen.name,
        replyTo: chosen.replyTo,
        signature: chosen.signature,
      });
      setCustomFromEmail(chosen.email);
    } else {
      setDynamicCatchall(null);
      setCustomFromEmail('');
    }
    setFromEmail(chosen.email);
    setFromName(chosen.name);
    setReplyTo(chosen.replyTo);
    const nextSig = normalizeSignatureForState(chosen.signature);
    const nextBody = applyIdentitySignatureToBody(
      body,
      nextSig,
      appliedSignatureRef.current
    );
    appliedSignatureRef.current = nextSig;
    setAppliedSignature(nextSig);
    if (nextBody !== body) {
      setBody(nextBody);
    }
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

  const effectiveForwardedAttachmentsHint =
    restoredUndoSnapshot?.forwardedAttachmentsHint ?? forwardedAttachmentsHint;
  const nonInlineForwarded = (effectiveForwardedAttachmentsHint || []).filter(
    (a) => !a.is_inline
  );

  const appendIncomingAttachments = (incoming: File[]) => {
    if (incoming.length === 0) return;
    const forwardedExistingBytes =
      mode === 'forward'
        ? nonInlineForwarded.reduce((sum, a) => sum + Math.max(0, a.size || 0), 0)
        : 0;
    const forwardedExistingCount =
      mode === 'forward' ? nonInlineForwarded.length : 0;
    const { accepted, rejected, reason } = validateOutgoingAttachmentAddition(
      latestDraftStateRef.current.files,
      incoming,
      MAX_OUTGOING_ATTACHMENT_BYTES,
      mode === 'forward'
        ? {
            extraExistingBytes: forwardedExistingBytes,
            extraExistingCount: forwardedExistingCount,
          }
        : undefined
    );
    if (accepted.length > 0) {
      updateAttachments((prev) => deduplicateAttachmentFiles(prev, accepted));
    }
    if (rejected.length > 0) {
      const first = rejected[0];
      setErrMsg(
        reason === 'too_many_files'
          ? tr(
              `单封邮件最多添加 ${MAX_OUTGOING_ATTACHMENT_COUNT} 个附件，已跳过「${first.name}」`,
              `A single email supports up to ${MAX_OUTGOING_ATTACHMENT_COUNT} attachments; skipped "${first.name}"`
            )
          : reason === 'single_too_large'
          ? tr(
              `附件「${first.name}」(${formatTGBytes(first.size)}) 超过 20 MB 限制`,
              `Attachment "${first.name}" (${formatTGBytes(first.size)}) exceeds the 20 MB limit`
            )
          : tr(
              `邮件附件总大小超过 20 MB 限制，已跳过「${first.name}」`,
              `Total attachments exceed 20 MB; skipped "${first.name}"`
            )
      );
    } else if (errMsg) {
      setErrMsg('');
    }
  };

  const resolveScheduledDeliverAt = (): string | null | undefined => {
    if (isFeedbackRecipient || scheduleChoice === 'now') return undefined;
    const target = new Date();
    if (scheduleChoice === '30m') {
      target.setTime(target.getTime() + 30 * 60 * 1000);
    } else if (scheduleChoice === '1h') {
      target.setTime(target.getTime() + 60 * 60 * 1000);
    } else if (scheduleChoice === 'tomorrow9') {
      target.setDate(target.getDate() + 1);
      target.setHours(9, 0, 0, 0);
    } else {
      if (!customSchedule) return null;
      const parsed = new Date(customSchedule);
      if (Number.isNaN(parsed.getTime())) return null;
      target.setTime(parsed.getTime());
    }
    if (target.getTime() <= Date.now()) return null;
    return target.toISOString();
  };

  const submitMail = async () => {
    if (sending || sendingRef.current) return;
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
    const effectiveSubject = subject.trim() || resolvedFallbackSubject;
    if (!effectiveSubject) {
      setErrMsg(tr('请填写邮件主题', 'Please enter an email subject'));
      subjectInputRef.current?.focus();
      return;
    }

    const scheduledDeliverAt = onQueued ? resolveScheduledDeliverAt() : undefined;
    if (scheduledDeliverAt === null) {
      setErrMsg(
        tr(
          '请选择晚于当前时间的定时发送时间',
          'Please choose a future send time'
        )
      );
      return;
    }

    sendingRef.current = true;
    setSending(true);
    setErrMsg('');
    triggerMicroFeedback(sendBtnRef.current, 'send');
    try {
      const atts: OutgoingAttachmentInput[] = [];
      for (const f of files) {
        atts.push(await fileToOutgoingAttachment(f));
      }
      const effectiveReplyToMsgId = resolveComposeSubmitReplyToMsgId({
        mode,
        effectiveSubject,
        fallbackSubject: resolvedFallbackSubject,
        replyToMsgId,
      });
      const outgoing = isFeedbackRecipient
        ? applyFeedbackVersionToOutgoing(
            effectiveSubject,
            body,
            feedbackVersionState.selection,
            {
              isReply:
                mode === 'reply' ||
                mode === 'reply_all' ||
                Boolean(effectiveReplyToMsgId),
              tr,
            }
          )
        : { subject: effectiveSubject, body };
      const payload: SendMailPayload = {
        account_id: fromAccountId,
        identity_id: selectedIdentityId > 0 ? selectedIdentityId : undefined,
        from_email: fromEmail.trim() || undefined,
        from_name: fromName.trim() || undefined,
        reply_to: replyTo.trim() || undefined,
        exclude_self: mode === 'reply_all' ? true : undefined,
        to: to.trim(),
        cc: showCc && cc.trim() ? cc.trim() : undefined,
        bcc: showBcc && bcc.trim() ? bcc.trim() : undefined,
        subject: outgoing.subject,
        text_body: outgoing.body,
        reply_to_msg_id: effectiveReplyToMsgId,
        forward_from_msg_id: forwardFromMsgId || undefined,
        attachments: atts.length > 0 ? atts : undefined,
      };
      const snapshot: ComposeUndoSnapshot = {
        mode,
        accountId: fromAccountId,
        identityId: selectedIdentityId > 0 ? selectedIdentityId : 0,
        fromEmail: fromEmail.trim(),
        fromName: fromName.trim(),
        replyTo: replyTo.trim(),
        to: to.trim(),
        cc: showCc ? cc : '',
        bcc: showBcc ? bcc : '',
        subject: outgoing.subject,
        body: outgoing.body,
        files: [...files],
        replyToMsgId: effectiveReplyToMsgId,
        forwardFromMsgId: forwardFromMsgId || undefined,
        forwardedAttachmentsHint: effectiveForwardedAttachmentsHint,
      };
      let sent: MessageSummary | null = null;
      let queued: OutboxItemSummary | null = null;
      if (onQueued) {
        queued = await api.enqueueOutbox({
          ...payload,
          ...(scheduledDeliverAt
            ? { deliver_at: scheduledDeliverAt }
            : { undo_window_sec: isFeedbackRecipient ? 0 : 5 }),
        });
      } else {
        sent = await api.sendMail(payload);
      }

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

      if (onQueued && queued) {
        sendingRef.current = false;
        setSending(false);
        if (!isFeedbackRecipient) {
          onQueued(queued, snapshot);
        }
        onClose();
        return;
      }

      sentFlyingRef.current = true;
      setSentJustFlew(true);
      if (backdropRef.current) {
        backdropRef.current.style.pointerEvents = 'none';
        backdropRef.current.removeAttribute('data-mh-modal-open');
      }
      flightHandleRef.current?.cancel();
      flightHandleRef.current = runComposeSentFlight(
        panelRef.current,
        backdropRef.current,
        () => {
          if (panelRef.current) panelRef.current.style.opacity = '0';
          if (backdropRef.current) backdropRef.current.style.opacity = '0';
          sentFlyingRef.current = false;
          sendingRef.current = false;
          setSending(false);
          if (sent) onSent(sent);
          onClose();
        }
      );
    } catch (err: unknown) {
      sendingRef.current = false;
      setSending(false);
      setErrMsg(
        err instanceof Error
          ? err.message
          : tr('发送邮件失败', 'Failed to send email')
      );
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

  const hasFileDrag = (dt: React.DragEvent['dataTransfer']) =>
    Array.from(dt?.types || []).includes('Files');

  const isModalInteractive = open && !sentJustFlew;

  return (
    <div
      ref={backdropRef}
      data-mh-modal-open={isModalInteractive ? '1' : undefined}
      role="dialog"
      aria-modal={isModalInteractive ? 'true' : undefined}
      style={!isModalInteractive ? { pointerEvents: 'none' } : undefined}
      onClick={handleRequestClose}
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 desktop-no-drag"
    >
      <form
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        onPaste={(e) => {
          const target = e.target as HTMLElement | null;
          const isBodyArea = target === bodyTextareaRef.current;
          const { files: pastedFiles, shouldPreventDefault } =
            resolveClipboardFilePaste(e.clipboardData, { isBodyArea });
          if (pastedFiles.length === 0) return;
          if (shouldPreventDefault) {
            e.preventDefault();
          }
          appendIncomingAttachments(pastedFiles);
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
            appendIncomingAttachments(dropped);
          }
        }}
        className={`relative w-full max-w-xl rounded-2xl bg-white dark:bg-tg-panel border shadow-2xl overflow-hidden flex flex-col max-h-[90vh] transition-[border-color,box-shadow,background-color] ${
          isDraggingFiles
            ? 'border-dashed border-2 border-blue-500 ring-4 ring-blue-500/15'
            : 'border-slate-200 dark:border-tg-elevated'
        }`}
      >
        {isDraggingFiles && (
          <div className="pointer-events-none absolute inset-2 z-20 rounded-xl bg-blue-500/8 dark:bg-blue-400/12 border-2 border-dashed border-blue-500/60 flex items-center justify-center backdrop-blur-[1px]">
            <div className="px-4 py-2 rounded-full bg-white/95 dark:bg-tg-surface/95 shadow-lg border border-blue-200 dark:border-blue-500/40 flex items-center gap-2 text-xs font-semibold text-blue-600 dark:text-blue-300">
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
        <div className="px-5 pt-3 pb-4 overflow-y-auto flex flex-col text-xs flex-1">
          {/* 发件身份 */}
          <div className="flex items-center gap-2.5 pb-2 border-b border-slate-100 dark:border-tg-border">
            <span className="w-12 shrink-0 text-slate-400 dark:text-tg-muted font-medium">
              {tr('发件人', 'From')}
            </span>
            <select
              value={selectedSenderOption?.key || ''}
              onChange={(e) => handleSenderSelectChange(e.target.value)}
              className="flex-1 min-w-0 py-1 bg-transparent text-slate-900 dark:text-white font-medium outline-none cursor-pointer"
            >
              {senderOptions.map((opt) => (
                <option
                  key={opt.key}
                  value={opt.key}
                  className="bg-white dark:bg-tg-panel text-slate-900 dark:text-white"
                >
                  {formatComposeSenderOptionLabel(opt, accounts, tr)}
                </option>
              ))}
            </select>
          </div>

          {/* 收件人 To + 按需展开 Cc / Bcc */}
          <div className="mt-2.5 flex items-center gap-2.5 pb-2 border-b border-slate-100 dark:border-tg-border">
            <span className="w-12 shrink-0 text-slate-400 dark:text-tg-muted font-medium">
              {tr('收件人', 'To')}
            </span>
            <input
              ref={toInputRef}
              type="text"
              required
              data-privacy="identity"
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

          {/* 按需展开：抄送 Cc（0fr -> 1fr 平滑折叠） */}
          <div
            data-open={showCc ? 'true' : 'false'}
            className="classic-fold-grid"
          >
            <div
              inert={!showCc ? true : undefined}
              className="classic-fold-clip"
            >
              <div className="pt-2.5 flex items-center gap-2.5 pb-2 border-b border-slate-100 dark:border-tg-border">
                <span className="w-12 shrink-0 text-slate-400 dark:text-tg-muted font-medium">
                  {tr('抄送', 'Cc')}
                </span>
                <input
                  ref={ccInputRef}
                  type="text"
                  tabIndex={showCc ? 0 : -1}
                  data-privacy="identity"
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
                    tabIndex={showCc ? 0 : -1}
                    onClick={() => setShowCc(false)}
                    title={tr('收起抄送', 'Hide Cc')}
                    className="p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* 按需展开：密送 Bcc（0fr -> 1fr 平滑折叠） */}
          <div
            data-open={showBcc ? 'true' : 'false'}
            className="classic-fold-grid"
          >
            <div
              inert={!showBcc ? true : undefined}
              className="classic-fold-clip"
            >
              <div className="pt-2.5 flex items-center gap-2.5 pb-2 border-b border-slate-100 dark:border-tg-border">
                <span className="w-12 shrink-0 text-slate-400 dark:text-tg-muted font-medium">
                  {tr('密送', 'Bcc')}
                </span>
                <input
                  ref={bccInputRef}
                  type="text"
                  tabIndex={showBcc ? 0 : -1}
                  data-privacy="identity"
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
                    tabIndex={showBcc ? 0 : -1}
                    onClick={() => setShowBcc(false)}
                    title={tr('收起密送', 'Hide Bcc')}
                    className="p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* 主题 Subject */}
          <div className="mt-2.5 flex items-center gap-2.5 pb-2 border-b border-slate-100 dark:border-tg-border">
            <span className="w-12 shrink-0 text-slate-400 dark:text-tg-muted font-medium">
              {tr('主题', 'Subject')}
            </span>
            <input
              ref={subjectInputRef}
              type="text"
              required={!resolvedFallbackSubject}
              data-privacy="content"
              value={subject}
              onChange={(e) => {
                markDirty();
                setSubject(e.target.value);
                if (errMsg && e.target.value.trim()) {
                  setErrMsg('');
                }
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && to.trim()) {
                  e.preventDefault();
                  void submitMail();
                  return;
                }
                if (e.key === 'Enter') {
                  e.preventDefault();
                  bodyTextareaRef.current?.focus();
                }
              }}
              placeholder={
                resolvedFallbackSubject
                  ? tr(
                      `留空自动使用：${resolvedFallbackSubject}`,
                      `Default: ${resolvedFallbackSubject}`
                    )
                  : tr('请输入邮件主题（必填）', 'Subject (required)')
              }
              title={
                resolvedFallbackSubject
                  ? tr(
                      `留空将自动使用「${resolvedFallbackSubject}」；直接输入即可改写主题`,
                      `Leave blank to auto-use "${resolvedFallbackSubject}"; type to override`
                    )
                  : undefined
              }
              className="flex-1 min-w-0 py-1 bg-transparent text-slate-900 dark:text-white font-medium placeholder:font-normal placeholder:text-slate-400 dark:placeholder:text-tg-faint outline-none"
            />
          </div>

          {/* 官方反馈专用辅助栏：快捷分类标签 + 版本/端型选择（仅收件人含官方反馈邮箱时显示） */}
          {isFeedbackRecipient && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-tg-border">
              <div className="w-full flex items-center gap-1.5 px-2 py-1 rounded-lg bg-blue-50/80 dark:bg-blue-500/10 text-[11px] font-medium text-blue-700 dark:text-blue-300">
                <Sparkles className="w-3 h-3 shrink-0" />
                <span>
                  {tr(
                    '详细说清楚你的需求会更快实现：Bug、改进、新功能都欢迎。',
                    'Detailed requests ship faster: bugs, improvements and new features are all welcome.'
                  )}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {[
                  { tag: tr('[许愿]', '[Wish]'), label: tr('许愿', 'Wish') },
                  { tag: '[Bug]', label: tr('Bug', 'Bug') },
                  { tag: tr('[建议]', '[Idea]'), label: tr('改进', 'Improve') },
                  { tag: tr('[咨询]', '[Help]'), label: tr('咨询', 'Help') },
                ].map((preset) => {
                  const activeTag = subject.trimStart().startsWith(preset.tag);
                  return (
                    <button
                      key={preset.tag}
                      type="button"
                      onClick={() => {
                        markDirty();
                        const stripped = subject
                          .replace(
                            /^\[(Bug|建议|咨询|改进|许愿|Idea|Help|Question|Wish)\]\s*/i,
                            ''
                          )
                          .trimStart();
                        const next = `${preset.tag} ${stripped}`;
                        setSubject(next);
                        if (errMsg) setErrMsg('');
                        window.setTimeout(() => {
                          const el = subjectInputRef.current;
                          if (el) {
                            el.focus();
                            el.setSelectionRange(next.length, next.length);
                          }
                        }, 15);
                      }}
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                        activeTag
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'bg-slate-100 hover:bg-slate-200/80 border-slate-200/80 text-slate-600 dark:bg-tg-input dark:hover:bg-tg-hover dark:border-tg-border dark:text-tg-muted'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <FeedbackDiagnosticControl
                  key={draftStorageKey}
                  attached={files.some(isDiagnosticLogFile)}
                  onAttachFile={(diagFile) => {
                    const baseFiles = latestDraftStateRef.current.files.filter(
                      (f) => !isDiagnosticLogFile(f)
                    );
                    const forwardedExistingBytes =
                      mode === 'forward'
                        ? nonInlineForwarded.reduce(
                            (sum, a) => sum + Math.max(0, a.size || 0),
                            0
                          )
                        : 0;
                    const forwardedExistingCount =
                      mode === 'forward' ? nonInlineForwarded.length : 0;
                    const { accepted, reason } =
                      validateOutgoingAttachmentAddition(
                        baseFiles,
                        [diagFile],
                        MAX_OUTGOING_ATTACHMENT_BYTES,
                        mode === 'forward'
                          ? {
                              extraExistingBytes: forwardedExistingBytes,
                              extraExistingCount: forwardedExistingCount,
                            }
                          : undefined
                      );
                    if (accepted.length === 0) {
                      setErrMsg(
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
                    if (errMsg) setErrMsg('');
                    updateAttachments((prev) => [
                      ...prev.filter((f) => !isDiagnosticLogFile(f)),
                      accepted[0],
                    ]);
                  }}
                  onDetachFile={() => {
                    updateAttachments((prev) =>
                      prev.filter((f) => !isDiagnosticLogFile(f))
                    );
                  }}
                  size="xs"
                />
                <FeedbackVersionPicker
                  selection={feedbackVersionState.selection}
                  detected={feedbackVersionState.detected}
                  versionOptions={feedbackVersionState.versionOptions}
                  onChange={(next) => {
                    markDirty();
                    feedbackVersionState.setSelection(next);
                  }}
                  onReset={() => {
                    markDirty();
                    feedbackVersionState.resetToDetected();
                  }}
                  placement="bottom"
                  align="right"
                  size="xs"
                />
              </div>
            </div>
          )}

          {/* 正文输入区（支持粘贴截图加附件 + ⌘Enter 发送） */}
          <div className="mt-2.5 pt-1">
            <textarea
              ref={bodyTextareaRef}
              rows={8}
              data-privacy="content"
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
                '输入邮件正文（可选，支持 ⌘V 粘贴截图/视频/文件、拖拽上传附件，⌘+Enter 发送）',
                'Message body (optional — paste screenshots, videos or files, drag & drop, ⌘+Enter to send)'
              )}
              className="w-full min-h-[168px] py-1.5 bg-transparent text-[13px] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-tg-faint outline-none resize-y leading-relaxed"
            />
          </div>

          {/* 转发原信附件自动复用提示 + 本地新增附件（图片直显缩略图与序号，支持点击查看大图） */}
          <div
            className={
              files.length > 0 ||
              (mode === 'forward' && nonInlineForwarded.length > 0)
                ? 'mt-2.5'
                : ''
            }
          >
            <ComposeAttachmentStrip
              files={files}
              variant="modal"
              onRemoveFile={(idx) =>
                updateAttachments((prev) => prev.filter((_, i) => i !== idx))
              }
              forwardedHint={
                mode === 'forward' && nonInlineForwarded.length > 0 ? (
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
                ) : undefined
              }
            />
          </div>

          <div
            data-open={errMsg ? 'true' : 'false'}
            className="classic-fold-grid"
          >
            <div inert={!errMsg ? true : undefined} className="classic-fold-clip">
              <div className="pt-2.5">
                <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-600 dark:text-rose-300">
                  {errMsg || retainedErrMsg}
                </div>
              </div>
            </div>
          </div>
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
                  appendIncomingAttachments(picked);
                }
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title={tr('添加附件或直接粘贴截图/视频/文件 (⌘V)', 'Attach files or paste screenshots, videos & files (⌘V)')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-slate-600 dark:text-tg-muted hover:bg-slate-200/70 dark:hover:bg-tg-hover cursor-pointer mh-pressable"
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

          <div className="flex items-center gap-2 min-w-0">
            {onQueued && !isFeedbackRecipient ? (
              <>
                <select
                  aria-label={tr('定时发送', 'Send later')}
                  value={scheduleChoice}
                  disabled={sending}
                  onChange={(e) =>
                    setScheduleChoice(
                      e.target.value as
                        | 'now'
                        | '30m'
                        | '1h'
                        | 'tomorrow9'
                        | 'custom'
                    )
                  }
                  className="h-8 max-w-[170px] rounded-xl border border-slate-200 dark:border-tg-border bg-white dark:bg-tg-elevated px-2 text-[11px] text-slate-600 dark:text-tg-muted outline-none focus:border-blue-400 cursor-pointer disabled:opacity-60"
                >
                  <option value="now">
                    {tr('立即发送（5 秒可撤回）', 'Send now (5s undo)')}
                  </option>
                  <option value="30m">{tr('30 分钟后', 'In 30 minutes')}</option>
                  <option value="1h">{tr('1 小时后', 'In 1 hour')}</option>
                  <option value="tomorrow9">
                    {tr('明天 09:00', 'Tomorrow 09:00')}
                  </option>
                  <option value="custom">{tr('自定义时间…', 'Custom time…')}</option>
                </select>
                {scheduleChoice === 'custom' && (
                  <input
                    type="datetime-local"
                    aria-label={tr('自定义定时时间', 'Custom send time')}
                    value={customSchedule}
                    disabled={sending}
                    onChange={(e) => setCustomSchedule(e.target.value)}
                    className="h-8 max-w-[180px] rounded-xl border border-slate-200 dark:border-tg-border bg-white dark:bg-tg-elevated px-2 text-[11px] text-slate-600 dark:text-tg-muted outline-none focus:border-blue-400 disabled:opacity-60"
                  />
                )}
              </>
            ) : null}
            <button
              ref={sendBtnRef}
              type="submit"
              disabled={sending}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 dark:bg-tg-accent dark:hover:bg-tg-accent-hover text-white text-xs font-semibold shadow-xs cursor-pointer disabled:opacity-60 mh-pressable shrink-0"
            >
              {sending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>
                {sending
                  ? tr('发送中...', 'Sending...')
                  : onQueued && scheduleChoice !== 'now' && !isFeedbackRecipient
                  ? tr('定时发送', 'Schedule Send')
                  : tr('发送 (⌘↵)', 'Send (⌘↵)')}
              </span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
