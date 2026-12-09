import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  MailOpen,
  Mail,
  Star,
  Trash2,
  Download,
  Copy,
  Check,
  FileText,
  Code2,
  Paperclip,
  KeyRound,
  Languages,
  Loader2,
  ArrowLeft,
  RefreshCw,
  Image as ImageIcon,
  ShieldCheck,
  ExternalLink,
  MoreHorizontal,
  Reply,
  ReplyAll,
  Forward,
  Eye,
  Film,
  Sun,
  Moon,
} from 'lucide-react';
import {
  api,
  copyText,
  formatBytes,
  type Attachment,
  type MessageDetail as MessageDetailType,
  type MessageSummary,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { buildMailSandboxUrl } from '../hooks/useMailTranslation';
import { useI18n } from '../i18n';
import {
  handleAttachmentLinkClick,
  handleRawMessageExportClick,
  useIsHostApp,
} from '../platform/bridge';
import {
  useMailDisplayPrefs,
  type DefaultMailBodyMode,
} from '../mailPrefs';
import type { ResolvedTheme } from '../theme';
import {
  formatSmartActionButtonLabel,
  resolveSmartMailActionLink,
  splitPlainTextWithLinks,
} from '../utils/mailActionLink';
import {
  getOfficialFeedbackBotName,
  isOfficialFeedbackEmail,
} from '../utils/officialFeedback';
import {
  detectMailTargetLang,
  isStaleSameLangTranslation,
} from '../utils/mailLanguage';
import {
  canMessageReplyAll,
  extractEmailAddresses,
} from '../utils/mailReply';
import { NativeRichMailBody } from '../tg/NativeRichMailBody';
import {
  AttachmentPreviewModal,
  getAttachmentPreviewKind,
  partitionMessageAttachments,
  type PreviewAttachmentTarget,
} from './AttachmentPreviewModal';
import { MailSandboxFrame } from './MailSandboxFrame';
import { SenderAvatar } from './SenderAvatar';
import { VideoThumbnailPreview } from './VideoThumbnailPreview';

export interface MailTranslationPatch {
  translated_subject: string;
  translated_body: string;
  translated_html?: string;
  has_translated_html: boolean;
}

interface MessageDetailProps {
  detail: MessageDetailType | null;
  pendingSummary?: MessageSummary | null;
  loading: boolean;
  resolvedTheme: ResolvedTheme;
  onBackMobile: () => void;
  onOpenPalette?: () => void;
  onToggleRead: (msg: MessageSummary | MessageDetailType) => void;
  onToggleStar: (msg: MessageSummary | MessageDetailType) => void;
  onDelete: (msg: MessageSummary | MessageDetailType) => void;
  onReply?: (detail: MessageDetailType) => void;
  onReplyAll?: (detail: MessageDetailType) => void;
  onForward?: (detail: MessageDetailType) => void;
  onTranslationUpdated?: (messageId: number, patch: MailTranslationPatch) => void;
}

export const MessageDetail: React.FC<MessageDetailProps> = ({
  detail,
  pendingSummary = null,
  loading,
  resolvedTheme,
  onBackMobile,
  onOpenPalette,
  onToggleRead,
  onToggleStar,
  onDelete,
  onReply,
  onReplyAll,
  onForward,
  onTranslationUpdated,
}) => {
  const { isEn, tr } = useI18n();
  const hostApp = useIsHostApp();
  const {
    defaultBodyMode,
    allowRemoteImages: defaultAllowRemoteImages,
    setDefaultBodyMode,
    setAllowRemoteImages: setGlobalAllowRemoteImages,
  } = useMailDisplayPrefs();
  const [bodyMode, setBodyMode] = useState<DefaultMailBodyMode>(defaultBodyMode);
  const viewMode: 'html' | 'text' = bodyMode === 'plain' ? 'text' : 'html';
  const [copiedOTP, setCopiedOTP] = useState(false);
  const [copiedVerify, setCopiedVerify] = useState(false);
  const [forceLightMail, setForceLightMail] = useState(false);
  const [trackedResolvedTheme, setTrackedResolvedTheme] =
    useState<ResolvedTheme>(resolvedTheme);
  const [allowRemoteImages, setAllowRemoteImages] = useState<boolean>(
    defaultAllowRemoteImages
  );
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [previewTarget, setPreviewTarget] =
    useState<PreviewAttachmentTarget | null>(null);
  const [failedImageIds, setFailedImageIds] = useState<Record<number, boolean>>(
    {}
  );

  const [showTranslated, setShowTranslated] = useState(false);
  const [transMode, setTransMode] = useState<'zh' | 'bilingual'>('zh');
  const [translating, setTranslating] = useState(false);
  const [translatedSubject, setTranslatedSubject] = useState(
    detail?.translated_subject || ''
  );
  const [translatedBody, setTranslatedBody] = useState(
    detail?.translated_body || ''
  );
  const [translatedHTML, setTranslatedHTML] = useState(
    detail?.translated_html || ''
  );
  const [hasTranslatedHTML, setHasTranslatedHTML] = useState(
    Boolean(detail?.has_translated_html)
  );
  const [transRev, setTransRev] = useState(0);
  const [translateErr, setTranslateErr] = useState('');
  const translateReqSeqRef = useRef(0);
  const richScrollRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const activeMail: MessageDetailType | MessageSummary | null =
    detail || pendingSummary;
  const activeMailKey = detail
    ? `full-${detail.id}`
    : pendingSummary
    ? `pending-${pendingSummary.id}`
    : 'none';
  const [trackedMailKey, setTrackedMailKey] = useState<string>(activeMailKey);
  const [showInitialLoading, setShowInitialLoading] = useState(false);

  // 渲染期同步对齐新邮件状态，避免 useEffect 晚一帧重置造成二次渲染闪烁或残留旧信译文状态
  if (activeMailKey !== trackedMailKey) {
    const prevId = trackedMailKey.replace(/^(?:full|pending)-/, '');
    const nextId = activeMail ? String(activeMail.id) : 'none';
    setTrackedMailKey(activeMailKey);
    if (prevId !== nextId) {
      setShowTranslated(false);
      setTranslating(false);
      setTranslateErr('');
      setBodyMode(defaultBodyMode);
      setForceLightMail(false);
      setAllowRemoteImages(defaultAllowRemoteImages);
      setTransRev(0);
      setCopiedOTP(false);
      setCopiedVerify(false);
      setMoreMenuOpen(false);
      setPreviewTarget(null);
      setFailedImageIds({});
    }
    setTranslatedSubject(detail?.translated_subject || '');
    setTranslatedBody(detail?.translated_body || '');
    setTranslatedHTML(detail?.translated_html || '');
    setHasTranslatedHTML(Boolean(detail?.has_translated_html));
  }

  // 面板切换日夜间主题时，立即归位单封邮件的临时白纸覆盖，确保邮件正文始终实时跟随面板日夜间切换
  if (resolvedTheme !== trackedResolvedTheme) {
    setTrackedResolvedTheme(resolvedTheme);
    setForceLightMail(false);
  }

  useLayoutEffect(() => {
    if (richScrollRef.current) {
      richScrollRef.current.scrollTop = 0;
    }
  }, [activeMail?.id, bodyMode]);

  useEffect(() => {
    setBodyMode(defaultBodyMode);
    setForceLightMail(false);
  }, [defaultBodyMode]);

  useEffect(() => {
    setAllowRemoteImages(defaultAllowRemoteImages);
  }, [defaultAllowRemoteImages]);

  useEffect(() => {
    translateReqSeqRef.current++;
  }, [activeMail?.id]);

  // 点击外部或按 Esc 关闭 ⋯ 更多浮层菜单（拦截 Esc 防止误退阅读视图）
  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (
        moreMenuRef.current &&
        !moreMenuRef.current.contains(ev.target as Node)
      ) {
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!loading || detail) {
      setShowInitialLoading(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setShowInitialLoading(true);
    }, 85);
    return () => window.clearTimeout(timer);
  }, [loading, detail, pendingSummary?.id]);

  const smartActionLink = useMemo(() => {
    if (!activeMail) return null;
    return resolveSmartMailActionLink({
      verifyUrl: activeMail.verify_url,
      subject: activeMail.subject,
      htmlBody: detail?.html_body || '',
      textBody: detail?.text_body || '',
      direction: activeMail.direction,
    });
  }, [
    activeMail?.id,
    activeMail?.verify_url,
    activeMail?.subject,
    activeMail?.direction,
    detail?.html_body,
    detail?.text_body,
  ]);

  const islandShellCls =
    'flex-1 min-h-0 overflow-hidden bg-white dark:bg-tg-canvas md:rounded-2xl md:border md:border-[#dce1e9] md:dark:border-white/[0.10] md:shadow-2xs md:dark:shadow-[0_2px_14px_rgba(0,0,0,0.42)]';

  if (loading && !activeMail && showInitialLoading) {
    return (
      <main className={`${islandShellCls} flex items-center justify-center text-xs text-slate-400 dark:text-tg-faint h-full`}>
        {tr('正在读取邮件正文...', 'Loading message...')}
      </main>
    );
  }

  if (!activeMail) {
    return (
      <main className={`${islandShellCls} flex flex-col items-center justify-center text-slate-400 dark:text-tg-faint select-none h-full px-6 text-center relative`}>
        <div className="hidden md:block absolute inset-x-0 top-0 h-14 desktop-drag-region" />
        <div className="w-12 h-12 rounded-2xl bg-[#f6f6f8] dark:bg-tg-bubble-in border border-black/[0.06] dark:border-white/[0.08] flex items-center justify-center text-tg-accent dark:text-tg-accent-soft mb-3">
          <MailOpen className="w-5 h-5" />
        </div>
        <p className="text-[14px] font-semibold text-[#1d1d1f] dark:text-tg-text">
          {tr('选择一封邮件查看详情', 'Select a message to read')}
        </p>
        <p className="text-xs text-[#86868b] dark:text-tg-subtle mt-1.5">
          {IS_LITE_EDITION
            ? tr(
                '支持富文本排版渲染、验证码提取、附件轻预览与原信导出',
                'Rich HTML rendering, instant OTP extraction, attachment preview & .eml export'
              )
            : tr(
                '支持富文本安全渲染、原位保留排版翻译、收发回信与附件轻预览',
                'Safe HTML rendering, layout-preserving translation, quick reply & attachment preview'
              )}
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-400 dark:text-tg-subtle">
          {onOpenPalette ? (
            <button
              type="button"
              onClick={onOpenPalette}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white dark:bg-tg-panel border border-slate-200/90 dark:border-white/[0.09] text-slate-500 dark:text-tg-muted hover:text-slate-800 dark:hover:text-tg-text hover:border-slate-300 dark:hover:bg-tg-panel-alt shadow-2xs transition-colors cursor-pointer"
            >
              <kbd className="font-mono text-[10px] px-1 py-[1px] rounded bg-slate-100 dark:bg-tg-input">
                ⌘K
              </kbd>
              <span>{tr('聚光灯全文搜索与快捷指令', 'Spotlight Search & Commands')}</span>
            </button>
          ) : null}
          <span className="hidden sm:inline">
            {IS_LITE_EDITION
              ? tr('J/K 切换 · S 星标 · # 删除', 'J/K Navigate · S Star · # Delete')
              : tr(
                  'C 写信 · R 回复 · J/K 切换 · # 删除',
                  'C Compose · R Reply · J/K Navigate · # Delete'
                )}
          </span>
        </div>
      </main>
    );
  }

  const downloadableAttachments = detail
    ? detail.attachments.filter((a) => !a.is_inline)
    : [];
  const effectiveMailDark = resolvedTheme === 'dark' && !forceLightMail;
  const showReplyAllItem = Boolean(
    !IS_LITE_EDITION && detail && canMessageReplyAll(detail)
  );

  const handleCopyCode = async () => {
    if (!activeMail.otp_code) return;
    await copyText(activeMail.otp_code);
    setCopiedOTP(true);
    setTimeout(() => setCopiedOTP(false), 1800);
  };

  const targetTranslateLang = detectMailTargetLang(
    activeMail.subject,
    detail?.text_body || activeMail.snippet,
    detail?.html_body || ''
  );

  const handleToggleTranslate = async (force = false) => {
    if (IS_LITE_EDITION || !detail) return;
    if (!force && showTranslated) {
      setShowTranslated(false);
      return;
    }
    const staleSameLang = isStaleSameLangTranslation({
      origSubject: detail.subject,
      origText: detail.text_body,
      origHTML: detail.html_body,
      transSubject: translatedSubject,
      transBody: translatedBody,
      transHTML: translatedHTML,
    });
    const readyCached =
      !staleSameLang &&
      ((Boolean(detail.html_body) ? hasTranslatedHTML : Boolean(translatedBody)) ||
        (!detail.html_body && Boolean(translatedSubject)));

    if (!force && readyCached) {
      setShowTranslated(true);
      return;
    }

    const targetId = detail.id;
    const reqSeq = ++translateReqSeqRef.current;
    setTranslating(true);
    setTranslateErr('');
    try {
      const res = await api.translateMessage(targetId, force);
      if (reqSeq !== translateReqSeqRef.current) return;
      const nextSub = res.translated_subject || '';
      const nextBody = res.translated_body || '';
      const nextHTML = res.translated_html || '';
      const nextHasHTML = Boolean(res.has_translated_html);
      setTranslatedSubject(nextSub);
      setTranslatedBody(nextBody);
      setTranslatedHTML(nextHTML);
      setHasTranslatedHTML(nextHasHTML);
      setTransRev((r) => r + 1);
      setShowTranslated(true);
      onTranslationUpdated?.(targetId, {
        translated_subject: nextSub,
        translated_body: nextBody,
        translated_html: nextHTML,
        has_translated_html: nextHasHTML,
      });
    } catch (e: unknown) {
      if (reqSeq !== translateReqSeqRef.current) return;
      setTranslateErr(
        e instanceof Error ? e.message : tr('翻译失败', 'Translation failed')
      );
    } finally {
      if (reqSeq === translateReqSeqRef.current) {
        setTranslating(false);
      }
    }
  };

  const handleAttachmentClick = (
    e: React.MouseEvent,
    att: Attachment
  ) => {
    if (!detail) return;
    const kind = getAttachmentPreviewKind(att);
    if (kind) {
      e.preventDefault();
      setPreviewTarget({
        messageId: detail.id,
        attachment: att,
        attachments: downloadableAttachments,
      });
      return;
    }
    handleAttachmentLinkClick(e, detail.id, att.id, att.filename);
  };

  const iframeSrc = detail
    ? buildMailSandboxUrl({
        messageId: detail.id,
        translatedMode: showTranslated ? transMode : 'off',
        transRev,
        dark: effectiveMailDark,
        allowRemoteImages,
        hostApp,
      })
    : '';

  const iconBtnCls =
    'p-1.5 rounded-lg text-slate-500 dark:text-tg-muted hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.055] dark:hover:bg-white/[0.08] transition-colors shrink-0 cursor-pointer';

  return (
    <main className={`${islandShellCls} flex flex-col min-w-0 h-full safe-area-top safe-area-bottom`}>
      {/* 极简瘦身顶部工具栏：仅常驻高频操作 + ⋯ 更多渐进式披露菜单（严格 h-14 与左中两岛水平贯通） */}
      <div className="h-14 px-4 md:px-6 bg-white dark:bg-tg-canvas border-b border-[#eef1f6] dark:border-white/[0.08] flex items-center justify-between gap-2 shrink-0 desktop-drag-region">
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            className="md:hidden inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-tg-text hover:bg-black/[0.055] dark:hover:bg-white/[0.08] shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{tr('返回', 'Back')}</span>
          </button>
        </div>

        <div className="flex items-center gap-1 ml-auto shrink-0">
          {!IS_LITE_EDITION ? (
            <>
              {onReply && (
                <button
                  type="button"
                  disabled={!detail}
                  onClick={() => detail && onReply(detail)}
                  title={tr('回复此邮件 (R)', 'Reply (R)')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-tg-accent hover:bg-tg-accent-hover disabled:opacity-55 text-white shadow-2xs transition-colors cursor-pointer disabled:cursor-wait"
                >
                  <Reply className="w-3.5 h-3.5" />
                  <span>{tr('回复', 'Reply')}</span>
                </button>
              )}

              <button
                type="button"
                disabled={translating || !detail}
                onClick={() => handleToggleTranslate(false)}
                title={
                  showTranslated
                    ? tr('切回原文（在 ⋯ 菜单可切双语对照）', 'Show original (Bilingual mode in ⋯ menu)')
                    : targetTranslateLang === 'en'
                    ? tr('一键保留排版译为英文', 'Translate to English')
                    : tr('一键保留排版译为中文', 'Translate to Chinese')
                }
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-55 disabled:cursor-wait ${
                  showTranslated
                    ? 'bg-tg-accent/10 text-tg-accent-ink border-tg-accent/25 dark:bg-tg-accent/22 dark:text-tg-accent-bright dark:border-tg-accent/40'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-900 dark:bg-tg-panel dark:text-tg-text dark:border-white/[0.10] dark:hover:bg-tg-surface'
                }`}
              >
                {translating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Languages className="w-3.5 h-3.5" />
                )}
                <span>{tr('译', 'Translate')}</span>
              </button>

              <div className="w-px h-4 bg-slate-200 dark:bg-white/[0.10] mx-0.5" />

              <button
                type="button"
                onClick={() => onToggleStar(activeMail)}
                title={
                  activeMail.is_starred
                    ? tr('取消星标 (S)', 'Unstar (S)')
                    : tr('加星标 (S)', 'Star (S)')
                }
                aria-label={activeMail.is_starred ? tr('取消星标', 'Unstar') : tr('加星标', 'Star')}
                className={iconBtnCls}
              >
                <Star
                  className={`w-4 h-4 ${
                    activeMail.is_starred ? 'fill-amber-400 text-amber-400' : ''
                  }`}
                />
              </button>

              <button
                type="button"
                onClick={() => onToggleRead(activeMail)}
                title={
                  activeMail.is_read
                    ? tr('标为未读 (U)', 'Mark Unread (U)')
                    : tr('标为已读 (U)', 'Mark Read (U)')
                }
                aria-label={
                  activeMail.is_read
                    ? tr('标为未读', 'Mark Unread')
                    : tr('标为已读', 'Mark Read')
                }
                className={iconBtnCls}
              >
                {activeMail.is_read ? (
                  <Mail className="w-4 h-4" />
                ) : (
                  <MailOpen className="w-4 h-4 text-tg-accent dark:text-tg-accent-soft" />
                )}
              </button>

              <button
                type="button"
                onClick={() => onDelete(activeMail)}
                title={tr('删除 (#)', 'Delete (#)')}
                aria-label={tr('删除', 'Delete')}
                className="p-1.5 rounded-lg text-slate-500 dark:text-tg-muted hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors shrink-0 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onToggleRead(activeMail)}
                title={
                  activeMail.is_read
                    ? tr('标为未读 (U)', 'Mark Unread (U)')
                    : tr('标为已读 (U)', 'Mark Read (U)')
                }
                aria-label={
                  activeMail.is_read
                    ? tr('标为未读', 'Mark Unread')
                    : tr('标为已读', 'Mark Read')
                }
                className={iconBtnCls}
              >
                {activeMail.is_read ? (
                  <Mail className="w-4 h-4" />
                ) : (
                  <MailOpen className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                )}
              </button>

              <button
                type="button"
                onClick={() => onToggleStar(activeMail)}
                title={
                  activeMail.is_starred
                    ? tr('取消星标 (S)', 'Unstar (S)')
                    : tr('加星标 (S)', 'Star (S)')
                }
                aria-label={activeMail.is_starred ? tr('取消星标', 'Unstar') : tr('加星标', 'Star')}
                className={iconBtnCls}
              >
                <Star
                  className={`w-4 h-4 ${
                    activeMail.is_starred ? 'fill-amber-400 text-amber-400' : ''
                  }`}
                />
              </button>

              <button
                type="button"
                onClick={() => onDelete(activeMail)}
                title={tr('删除 (#)', 'Delete (#)')}
                aria-label={tr('删除', 'Delete')}
                className="p-1.5 rounded-lg text-slate-500 dark:text-tg-muted hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors shrink-0 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </>
          )}

          {/* ⋯ 更多浮层菜单 */}
          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreMenuOpen((v) => !v)}
              title={tr('更多阅读与排版选项', 'More options')}
              aria-label={tr('更多选项', 'More options')}
              aria-expanded={moreMenuOpen}
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                moreMenuOpen
                  ? 'bg-black/[0.08] text-slate-900 dark:bg-white/[0.12] dark:text-white'
                  : 'text-slate-500 dark:text-tg-muted hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.055] dark:hover:bg-white/[0.08]'
              }`}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {moreMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-64 rounded-2xl tg-mac-menu p-2 z-40 text-xs text-slate-700 dark:text-tg-text space-y-1.5 select-none tg-pop-in">
                {/* Full 版发信扩展项：回复全部 / 转发 */}
                {!IS_LITE_EDITION && detail && (showReplyAllItem || onForward) && (
                  <>
                    <div className="space-y-0.5">
                      {showReplyAllItem && onReplyAll && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            onReplyAll(detail);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-2 font-medium">
                            <ReplyAll className="w-3.5 h-3.5 text-slate-500 dark:text-tg-muted" />
                            <span>{tr('回复全部', 'Reply All')}</span>
                          </span>
                          <kbd className="text-[10px] font-mono text-slate-400 dark:text-tg-subtle">
                            A
                          </kbd>
                        </button>
                      )}

                      {onForward && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            onForward(detail);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-2 font-medium">
                            <Forward className="w-3.5 h-3.5 text-slate-500 dark:text-tg-muted" />
                            <span>{tr('转发邮件', 'Forward')}</span>
                          </span>
                          <kbd className="text-[10px] font-mono text-slate-400 dark:text-tg-subtle">
                            F
                          </kbd>
                        </button>
                      )}
                    </div>
                    <div className="h-px bg-slate-200/80 dark:bg-white/10 mx-1" />
                  </>
                )}

                {/* 阅读排版单选组 + 设为默认勾选 */}
                <div className="px-1.5 py-1 space-y-1.5">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-tg-subtle px-1">
                    {tr('阅读排版', 'Reading Layout')}
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-white/[0.08]">
                    <button
                      type="button"
                      onClick={() => {
                        setBodyMode('rich');
                        setForceLightMail(false);
                      }}
                      className={`py-1 px-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                        bodyMode === 'rich'
                          ? 'bg-white dark:bg-tg-elevated-alt text-slate-900 dark:text-white shadow-2xs'
                          : 'text-slate-500 dark:text-tg-muted hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Code2 className="w-3 h-3 shrink-0" />
                      <span className="truncate">{tr('富文本', 'Rich')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBodyMode('original');
                        setForceLightMail(false);
                      }}
                      className={`py-1 px-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                        bodyMode === 'original'
                          ? 'bg-white dark:bg-tg-elevated-alt text-slate-900 dark:text-white shadow-2xs'
                          : 'text-slate-500 dark:text-tg-muted hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <MailOpen className="w-3 h-3 shrink-0" />
                      <span className="truncate">{tr('原信', 'Original')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBodyMode('plain');
                      }}
                      className={`py-1 px-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                        bodyMode === 'plain'
                          ? 'bg-white dark:bg-tg-elevated-alt text-slate-900 dark:text-white shadow-2xs'
                          : 'text-slate-500 dark:text-tg-muted hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <FileText className="w-3 h-3 shrink-0" />
                      <span className="truncate">{tr('纯文本', 'Plain')}</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setDefaultBodyMode(bodyMode)}
                    className="w-full px-1.5 py-1 rounded-lg hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center justify-between text-[11px] text-slate-600 dark:text-tg-text/90 transition-colors cursor-pointer"
                  >
                    <span>{tr('设为默认排版', 'Set as default layout')}</span>
                    <span
                      className={`w-4 h-4 rounded flex items-center justify-center border ${
                        defaultBodyMode === bodyMode
                          ? IS_LITE_EDITION
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'bg-tg-accent border-tg-accent text-white'
                          : 'border-slate-300 dark:border-white/25'
                      }`}
                    >
                      {defaultBodyMode === bodyMode && (
                        <Check className="w-3 h-3" />
                      )}
                    </span>
                  </button>

                  {/* 暗色模式且为 HTML 排版（富文本/原信）时：默认自适应暗色跟随面板，支持单封临时切原色白纸 */}
                  {resolvedTheme === 'dark' && bodyMode !== 'plain' && (
                    <div className="pt-0.5">
                      <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-white/[0.08]">
                        <button
                          type="button"
                          onClick={() => setForceLightMail(false)}
                          className={`py-1 px-2 rounded-lg text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer ${
                            !forceLightMail
                              ? 'bg-white dark:bg-tg-elevated-alt text-slate-900 dark:text-white shadow-2xs'
                              : 'text-slate-500 dark:text-tg-muted'
                          }`}
                        >
                          <Moon className="w-3 h-3" />
                          <span>{tr('自适应暗色', 'Adaptive Dark')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setForceLightMail(true)}
                          className={`py-1 px-2 rounded-lg text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer ${
                            forceLightMail
                              ? 'bg-white dark:bg-tg-elevated-alt text-slate-900 dark:text-white shadow-2xs'
                              : 'text-slate-500 dark:text-tg-muted'
                          }`}
                        >
                          <Sun className="w-3 h-3 text-amber-400" />
                          <span>{tr('原色白纸', 'Light Paper')}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* 隐私图片开关 */}
                <div className="h-px bg-slate-200/80 dark:bg-white/10 mx-1" />
                <div className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => setAllowRemoteImages((v) => !v)}
                    className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2">
                      {allowRemoteImages ? (
                        <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
                      ) : (
                        <ImageIcon className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
                      )}
                      <span>
                        {allowRemoteImages
                          ? tr('屏蔽本封外链图片', 'Block images in this mail')
                          : tr('显示本封外链图片', 'Show images in this mail')}
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const next = !defaultAllowRemoteImages;
                      setGlobalAllowRemoteImages(next);
                      setAllowRemoteImages(next);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-tg-text/90 transition-colors cursor-pointer"
                  >
                    <span>
                      {tr('默认自动加载外链图片', 'Auto-load remote images')}
                    </span>
                    <span
                      className={`w-4 h-4 rounded flex items-center justify-center border ${
                        defaultAllowRemoteImages
                          ? IS_LITE_EDITION
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'bg-tg-accent border-tg-accent text-white'
                          : 'border-slate-300 dark:border-white/25'
                      }`}
                    >
                      {defaultAllowRemoteImages && (
                        <Check className="w-3 h-3" />
                      )}
                    </span>
                  </button>
                </div>

                {/* 翻译开启时的子项控制 */}
                {!IS_LITE_EDITION && showTranslated && (
                  <>
                    <div className="h-px bg-slate-200/80 dark:bg-white/10 mx-1" />
                    <div className="px-1.5 py-1 space-y-1.5">
                      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-tg-subtle px-1">
                        {tr('翻译模式', 'Translation View')}
                      </div>
                      <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-white/[0.08]">
                        <button
                          type="button"
                          onClick={() => setTransMode('zh')}
                          className={`py-1 px-2 rounded-lg text-[11px] font-medium cursor-pointer ${
                            transMode === 'zh'
                              ? 'bg-white dark:bg-tg-elevated-alt text-tg-accent-ink dark:text-white shadow-2xs'
                              : 'text-slate-500 dark:text-tg-muted'
                          }`}
                        >
                          {tr('仅看译文', 'Translated')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setTransMode('bilingual')}
                          className={`py-1 px-2 rounded-lg text-[11px] font-medium cursor-pointer ${
                            transMode === 'bilingual'
                              ? 'bg-white dark:bg-tg-elevated-alt text-tg-accent-ink dark:text-white shadow-2xs'
                              : 'text-slate-500 dark:text-tg-muted'
                          }`}
                        >
                          {tr('双语对照', 'Bilingual')}
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={translating}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void handleToggleTranslate(true);
                        }}
                        className="w-full px-2 py-1 rounded-lg hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center gap-2 text-[11px] text-tg-accent-ink dark:text-tg-accent-soft cursor-pointer"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${translating ? 'animate-spin' : ''}`}
                        />
                        <span>{tr('重新翻译此邮件', 'Re-translate email')}</span>
                      </button>
                    </div>
                  </>
                )}

                {/* 底部通用基本功：导出 .eml 原信 */}
                <div className="h-px bg-slate-200/80 dark:bg-white/10 mx-1" />
                <a
                  href={api.getRawMessageUrl(activeMail.id)}
                  download
                  onClick={(e) => {
                    setMoreMenuOpen(false);
                    handleRawMessageExportClick(e, activeMail.id, `maillite-${activeMail.id}.eml`);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center gap-2 font-medium text-slate-700 dark:text-tg-text transition-colors"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500 dark:text-tg-muted" />
                  <span>{tr('导出原信 (.eml)', 'Export Original (.eml)')}</span>
                </a>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 邮件头部信息区（严格锁定 24px 垂直基准线 + 按需 36px 紧凑单行胶囊条；未命中缓存加载期亦以 0ms 瞬切渲染新邮件摘要表头） */}
      {(() => {
        const isOutboundDetail = activeMail.direction === 'outbound';
        const isFromFeedbackBot = isOfficialFeedbackEmail(activeMail.from_address);
        const isToFeedbackBot = isOfficialFeedbackEmail(activeMail.to_address);
        const avatarAddr = isOutboundDetail ? activeMail.to_address : activeMail.from_address;
        const avatarLabel =
          (isOutboundDetail && isToFeedbackBot) || (!isOutboundDetail && isFromFeedbackBot)
            ? 'MailLite'
            : isOutboundDetail
            ? activeMail.to_address
            : activeMail.from_name;
        const showBlockedImgHint = Boolean(
          detail && viewMode === 'html' && detail.has_remote_images && !allowRemoteImages
        );
        const showSmartStrip =
          Boolean(activeMail.otp_code) || Boolean(smartActionLink) || showBlockedImgHint;

        return (
          <div className="px-4 md:px-6 pt-4 pb-3.5 bg-white dark:bg-tg-canvas border-b border-[#eef1f6] dark:border-white/[0.08] shrink-0 space-y-3">
            <div className="flex items-start gap-3">
              <SenderAvatar
                address={avatarAddr}
                name={avatarLabel}
                sizeClass="w-10 h-10 mt-0.5"
                roundedClass="rounded-[10px]"
              />

              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-baseline justify-between gap-3">
                  <h1 className="text-[17px] font-bold text-[#1d1d1f] dark:text-tg-text leading-snug break-words">
                    {activeMail.subject || tr('（无主题）', '(No subject)')}
                  </h1>
                  <span className="text-xs text-slate-400 dark:text-tg-subtle tabular-nums shrink-0">
                    {new Date(activeMail.received_at).toLocaleString(
                      isEn ? 'en-US' : 'zh-CN',
                      { hour12: false }
                    )}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-tg-muted">
                  <span className="inline-flex items-center gap-1.5 truncate max-w-full">
                    <strong className="font-semibold text-slate-800 dark:text-tg-text">
                      {isFromFeedbackBot
                        ? getOfficialFeedbackBotName(tr)
                        : activeMail.from_name || activeMail.from_address}
                    </strong>
                    {isFromFeedbackBot && (
                      <span className="px-1.5 py-[0.5px] rounded-[4px] bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[9.5px] font-bold tracking-wider uppercase">
                        BOT
                      </span>
                    )}
                    {(isFromFeedbackBot || activeMail.from_name) && activeMail.from_address && (
                      <span className="text-slate-400 dark:text-tg-subtle">
                        &lt;{activeMail.from_address}&gt;
                      </span>
                    )}
                  </span>

                  <span className="text-slate-300 dark:text-tg-faint">·</span>

                  <span className="inline-flex flex-wrap items-center gap-1.5 text-[11.2px]">
                    <span>{tr('收件人:', 'To:')}</span>
                    <strong
                      className={`font-medium px-1.5 py-0.5 rounded-[5px] ${
                        IS_LITE_EDITION
                          ? 'text-emerald-700 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-500/18'
                          : 'text-tg-accent-ink bg-tg-accent/10 dark:text-tg-accent-bright dark:bg-tg-accent/20'
                      }`}
                    >
                      {activeMail.account_email}
                    </strong>
                    {activeMail.to_address &&
                      activeMail.to_address.trim().toLowerCase() !==
                        activeMail.account_email.trim().toLowerCase() && (
                        <span className="inline-flex items-center gap-1 text-slate-500 dark:text-tg-muted">
                          <span>
                            →{' '}
                            {isToFeedbackBot
                              ? `${getOfficialFeedbackBotName(tr)} <${activeMail.to_address}>`
                              : activeMail.to_address}
                          </span>
                          {isToFeedbackBot && (
                            <span className="px-1 py-[0.5px] rounded-[4px] bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[9px] font-bold tracking-wider uppercase">
                              BOT
                            </span>
                          )}
                        </span>
                      )}
                  </span>

                  {activeMail.mailbox && activeMail.mailbox.toUpperCase() !== 'INBOX' && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-medium">
                      {activeMail.mailbox}
                    </span>
                  )}

                  {activeMail.raw_size > 0 && (
                    <span className="text-[11.2px] text-slate-400 dark:text-tg-subtle">
                      · {tr(`大小 ${formatBytes(activeMail.raw_size)}`, `Size ${formatBytes(activeMail.raw_size)}`)}
                    </span>
                  )}
                </div>

                {activeMail.cc_address && activeMail.cc_address.trim() && (
                  <div className="text-[11px] text-slate-500 dark:text-tg-muted break-words">
                    <span className="font-medium text-slate-600 dark:text-tg-text/90">
                      {tr('抄送 (Cc):', 'Cc:')}
                    </span>{' '}
                    <span>{activeMail.cc_address}</span>
                  </div>
                )}

                {activeMail.direction !== 'outbound' &&
                  (() => {
                    const rtList = extractEmailAddresses(activeMail.reply_to);
                    if (rtList.length === 0) return null;
                    const rtJoined = rtList.join(', ');
                    const fromNorm = (activeMail.from_address || '').trim().toLowerCase();
                    if (rtList.length === 1 && rtList[0].toLowerCase() === fromNorm) {
                      return null;
                    }
                    return (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 break-words">
                        <span className="font-medium text-slate-600 dark:text-slate-300">
                          {tr('回复至 (Reply-To):', 'Reply-To:')}
                        </span>{' '}
                        <span>{rtJoined}</span>
                      </div>
                    );
                  })()}
              </div>
            </div>

            {showTranslated && translatedSubject && (
              <div className="flex items-start justify-between gap-2 text-sm text-slate-900 dark:text-tg-text bg-tg-accent/[0.08] dark:bg-tg-accent/[0.16] border border-tg-accent/20 dark:border-tg-accent/35 px-3 py-1.5 rounded-lg">
                <div className="flex items-start gap-2 min-w-0">
                  <Languages className="w-4 h-4 text-tg-accent dark:text-tg-accent-soft shrink-0 mt-0.5" />
                  <span className="font-medium break-words">
                    {translatedSubject}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0 text-xs pt-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      setTransMode((m) => (m === 'zh' ? 'bilingual' : 'zh'))
                    }
                    className="text-tg-accent-ink hover:text-tg-accent-hover dark:text-tg-accent-bright dark:hover:text-white font-medium cursor-pointer"
                  >
                    {transMode === 'bilingual'
                      ? tr('双语', 'Bilingual')
                      : tr('译文', 'Translated')}
                  </button>
                </div>
              </div>
            )}

            {translateErr && (
              <div className="px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-xs text-rose-700 dark:text-rose-300">
                {translateErr}
              </div>
            )}

            {/* 按需 36px 紧凑单行胶囊工具条（无验证码/激活链接/图片拦截时自动隐身） */}
            {showSmartStrip && (
              <div className="min-h-9 px-2.5 py-1 rounded-[9px] bg-[#f8fafc] dark:bg-tg-panel border border-slate-200/85 dark:border-white/[0.08] flex flex-wrap items-center gap-2 text-xs">
                {activeMail.otp_code && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-[6px] bg-emerald-50 dark:bg-emerald-500/16 border border-emerald-200 dark:border-emerald-500/30 text-emerald-900 dark:text-emerald-200 font-semibold">
                    <KeyRound className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span className="font-mono text-[13px] tracking-wider font-bold">
                      {activeMail.otp_code}
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyCode}
                      className="ml-0.5 inline-flex items-center gap-1 px-1.5 py-[1.5px] rounded-[4px] bg-emerald-600 hover:bg-emerald-500 text-white text-[10.5px] font-semibold transition-colors cursor-pointer"
                    >
                      {copiedOTP ? (
                        <>
                          <Check className="w-2.5 h-2.5" />
                          <span>{tr('已复制', 'Copied')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-2.5 h-2.5" />
                          <span>{tr('一键复制', 'Copy')}</span>
                        </>
                      )}
                    </button>
                  </span>
                )}

                {smartActionLink && (
                  <div className="inline-flex items-center gap-1.5 min-w-0">
                    <a
                      href={smartActionLink.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={smartActionLink.url}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] bg-tg-accent/10 hover:bg-tg-accent/18 dark:bg-tg-accent/24 dark:hover:bg-tg-accent/34 border border-tg-accent/25 dark:border-tg-accent/35 text-tg-accent-ink dark:text-tg-accent-bright font-medium transition-colors max-w-[280px]"
                    >
                      <ExternalLink className="w-3 h-3 shrink-0" />
                      <span className="truncate">
                        {formatSmartActionButtonLabel(smartActionLink, isEn)}
                      </span>
                    </a>
                    <button
                      type="button"
                      onClick={async () => {
                        await copyText(smartActionLink.url);
                        setCopiedVerify(true);
                        setTimeout(() => setCopiedVerify(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11.3px] text-tg-accent-ink hover:text-tg-accent-hover dark:text-tg-accent-soft dark:hover:text-tg-accent-bright font-medium cursor-pointer shrink-0"
                    >
                      {copiedVerify ? (
                        <>
                          <Check className="w-3 h-3" />
                          <span>{tr('已复制', 'Copied')}</span>
                        </>
                      ) : (
                        <span>{tr('复制链接', 'Copy Link')}</span>
                      )}
                    </button>
                  </div>
                )}

                {showBlockedImgHint && (
                  <div className="ml-auto inline-flex items-center gap-1.5 text-[11.3px] text-slate-500 dark:text-tg-muted">
                    <ShieldCheck className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <span className="hidden sm:inline">
                      {tr('已屏蔽外链图片 ·', 'Images blocked ·')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setAllowRemoteImages(true)}
                      className="text-slate-700 hover:text-tg-accent-ink dark:text-tg-text dark:hover:text-tg-accent-soft font-semibold underline underline-offset-2 cursor-pointer"
                    >
                      {tr('显示图片', 'Show Images')}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* 附件卡片列表（图片与视频附件直接显示缩略图并支持灯箱预览/播放；PDF 等文件保持紧凑胶囊） */}
            {detail &&
              downloadableAttachments.length > 0 &&
              (() => {
                const { inlineMedia, fileAttachments } =
                  partitionMessageAttachments(
                    downloadableAttachments,
                    failedImageIds
                  );
                let imageCounter = 0;
                let videoCounter = 0;
                return (
                  <div className="pt-0.5 space-y-2">
                    {inlineMedia.length > 0 && (
                      <div className="flex flex-wrap gap-2 max-h-[140px] overflow-y-auto pr-1">
                        {inlineMedia.map((att) => {
                          const isVideo =
                            getAttachmentPreviewKind(att) === 'video';
                          const order = isVideo
                            ? ++videoCounter
                            : ++imageCounter;
                          const badgeText = isVideo
                            ? tr(`视频${order}`, `Vid ${order}`)
                            : tr(`图${order}`, `#${order}`);
                          const inlineUrl = api.getAttachmentUrl(
                            detail.id,
                            att.id,
                            true
                          );
                          const downloadUrl = api.getAttachmentUrl(
                            detail.id,
                            att.id,
                            false
                          );
                          return (
                            <div
                              key={att.id}
                              className={`${
                                isVideo ? 'group/attvid' : 'group/mdimg'
                              } w-[156px] sm:w-[172px] flex flex-col rounded-lg bg-slate-100/90 hover:bg-slate-200/75 dark:bg-tg-panel dark:hover:bg-tg-panel-alt border border-slate-200/90 dark:border-white/[0.09] text-xs text-slate-700 dark:text-tg-text transition-colors overflow-hidden shrink-0`}
                            >
                              <a
                                href={inlineUrl}
                                onClick={(e) => handleAttachmentClick(e, att)}
                                title={
                                  isVideo
                                    ? tr(
                                        `点击播放视频（视频 ${order}）`,
                                        `Click to play video (Video ${order})`
                                      )
                                    : tr(
                                        `点击查看大图（图 ${order}）`,
                                        `Click to view full image (Img ${order})`
                                      )
                                }
                                className={`relative h-[78px] sm:h-[86px] w-full flex items-center justify-center overflow-hidden ${
                                  isVideo
                                    ? 'bg-slate-900/92 dark:bg-black/75 cursor-pointer'
                                    : 'bg-white/90 dark:bg-tg-canvas-deep cursor-zoom-in'
                                }`}
                              >
                                {isVideo ? (
                                  <VideoThumbnailPreview
                                    src={inlineUrl}
                                    variant="detail"
                                    onError={() =>
                                      setFailedImageIds((prev) =>
                                        prev[att.id]
                                          ? prev
                                          : { ...prev, [att.id]: true }
                                      )
                                    }
                                  />
                                ) : (
                                  <img
                                    src={inlineUrl}
                                    alt={att.filename}
                                    loading="lazy"
                                    decoding="async"
                                    onError={() =>
                                      setFailedImageIds((prev) =>
                                        prev[att.id]
                                          ? prev
                                          : { ...prev, [att.id]: true }
                                      )
                                    }
                                    className="max-w-full max-h-full w-auto h-auto object-contain"
                                  />
                                )}
                                <span className="pointer-events-none absolute bottom-0 left-0 px-1.5 py-[2px] rounded-tr-[5px] bg-slate-950/72 dark:bg-black/78 text-white text-[10px] font-semibold leading-none tracking-tight tabular-nums">
                                  {badgeText}
                                </span>
                              </a>
                              <div className="flex items-center justify-between border-t border-slate-200/80 dark:border-white/[0.09]">
                                <a
                                  href={inlineUrl}
                                  onClick={(e) => handleAttachmentClick(e, att)}
                                  title={`${att.filename} (${
                                    att.size > 0
                                      ? formatBytes(att.size)
                                      : tr('未知大小', 'Unknown size')
                                  })`}
                                  className="min-w-0 flex-1 pl-2 pr-1.5 py-1 truncate text-[11px] font-medium cursor-pointer"
                                >
                                  {att.filename}
                                </a>
                                <a
                                  href={downloadUrl}
                                  download={att.filename}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleAttachmentLinkClick(
                                      e,
                                      detail.id,
                                      att.id,
                                      att.filename
                                    );
                                  }}
                                  title={tr(
                                    '下载原文件',
                                    'Download original file'
                                  )}
                                  aria-label={tr(
                                    '下载原文件',
                                    'Download original file'
                                  )}
                                  className="px-2 py-1 border-l border-slate-200/80 dark:border-white/[0.09] hover:bg-slate-200 dark:hover:bg-tg-hover text-tg-accent-ink dark:text-tg-accent-soft transition-colors shrink-0"
                                >
                                  <Download className="w-3 h-3" />
                                </a>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {fileAttachments.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {fileAttachments.map((att) => {
                          const previewKind = getAttachmentPreviewKind(att);
                          const downloadUrl = api.getAttachmentUrl(
                            detail.id,
                            att.id,
                            false
                          );
                          return (
                            <div
                              key={att.id}
                              className="inline-flex items-center rounded-lg bg-slate-100/90 hover:bg-slate-200/80 dark:bg-tg-panel dark:hover:bg-tg-panel-alt border border-slate-200/90 dark:border-white/[0.09] text-xs text-slate-700 dark:text-tg-text transition-colors overflow-hidden"
                            >
                              <a
                                href={downloadUrl}
                                download={previewKind ? undefined : att.filename}
                                onClick={(e) => handleAttachmentClick(e, att)}
                                title={
                                  previewKind === 'video'
                                    ? tr('点击播放视频', 'Click to play video')
                                    : previewKind
                                    ? tr('点击预览附件', 'Click to preview')
                                    : tr('点击下载附件', 'Click to download')
                                }
                                className="inline-flex items-center gap-2 pl-2.5 pr-2 py-1.5 cursor-pointer"
                              >
                                {previewKind === 'video' ? (
                                  <Film className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft shrink-0" />
                                ) : previewKind ? (
                                  <Eye className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft shrink-0" />
                                ) : (
                                  <Paperclip className="w-3.5 h-3.5 text-slate-500 dark:text-tg-muted shrink-0" />
                                )}
                                <span className="max-w-[180px] truncate font-medium">
                                  {att.filename}
                                </span>
                                <span className="text-[11px] text-slate-400 dark:text-tg-subtle">
                                  (
                                  {att.size > 0
                                    ? formatBytes(att.size)
                                    : tr('未知大小', 'Unknown size')}
                                  )
                                </span>
                              </a>
                              <a
                                href={downloadUrl}
                                download={att.filename}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAttachmentLinkClick(
                                    e,
                                    detail.id,
                                    att.id,
                                    att.filename
                                  );
                                }}
                                title={tr(
                                  '下载原文件',
                                  'Download original file'
                                )}
                                aria-label={tr(
                                  '下载原文件',
                                  'Download original file'
                                )}
                                className="px-2 py-1.5 border-l border-slate-200/80 dark:border-white/[0.09] hover:bg-slate-200 dark:hover:bg-tg-hover text-tg-accent-ink dark:text-tg-accent-soft transition-colors"
                              >
                                <Download className="w-3.5 h-3.5" />
                              </a>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}
          </div>
        );
      })()}

      {/* 无套娃平铺信纸正文区（严格锁定 px-4 md:px-6 24px 垂直左对齐基准线） */}
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col bg-white dark:bg-tg-canvas desktop-no-drag">
        {(() => {
          if (!detail) {
            return (
              <div className="w-full flex-1 min-h-0 bg-white dark:bg-tg-canvas px-4 md:px-6 py-5 flex items-center justify-center text-xs text-slate-400 dark:text-tg-faint">
                {showInitialLoading ? (
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{tr('正在读取邮件正文...', 'Loading message...')}</span>
                  </span>
                ) : null}
              </div>
            );
          }

          const needsBilingualSandbox =
            bodyMode === 'rich' &&
            showTranslated &&
            transMode === 'bilingual' &&
            Boolean(detail.html_body);
          const useOriginalSandbox =
            bodyMode === 'original' || needsBilingualSandbox;

          if (useOriginalSandbox) {
            return (
              <div className="flex-1 min-h-0 px-4 md:px-6 py-3.5 overflow-hidden flex flex-col desktop-no-drag">
                <MailSandboxFrame
                  frameKey={`${detail.id}-${showTranslated ? transMode : 'orig'}-${transRev}-${
                    effectiveMailDark ? 'dark' : 'light'
                  }-${allowRemoteImages ? 'img1' : 'img0'}-${hostApp ? 'host1' : 'host0'}`}
                  contentIdentity={String(detail.id)}
                  title={`message-${detail.id}`}
                  src={iframeSrc}
                  dark={effectiveMailDark}
                  lightSurfaceClassName="bg-white border-slate-200/90 dark:border-white/[0.12] shadow-2xs"
                  darkSurfaceClassName="bg-tg-canvas border-white/[0.09] shadow-2xs"
                />
              </div>
            );
          }

          const activeRichHTML =
            bodyMode === 'rich'
              ? showTranslated
                ? translatedHTML || (!translatedBody ? detail.html_body : '')
                : detail.html_body
              : '';

          return (
            <div
              ref={richScrollRef}
              className="w-full flex-1 min-h-0 bg-white dark:bg-tg-canvas px-4 md:px-6 py-5 overflow-y-auto desktop-no-drag"
            >
              {activeRichHTML ? (
                forceLightMail && resolvedTheme === 'dark' ? (
                  <div className="rounded-xl bg-white text-slate-900 p-4 md:p-5 border border-white/[0.12] shadow-2xs">
                    <NativeRichMailBody
                      messageId={detail.id}
                      html={activeRichHTML}
                      variant="rich"
                      attachments={detail.attachments}
                      resolvedTheme="light"
                      allowRemoteImages={allowRemoteImages}
                      collapsible={false}
                    />
                  </div>
                ) : (
                  <NativeRichMailBody
                    messageId={detail.id}
                    html={activeRichHTML}
                    variant="rich"
                    attachments={detail.attachments}
                    resolvedTheme={resolvedTheme}
                    allowRemoteImages={allowRemoteImages}
                    collapsible={false}
                  />
                )
              ) : (
                <pre className="whitespace-pre-wrap break-words font-sans text-sm text-[#1d1d1f] dark:text-tg-text leading-relaxed">
                  {splitPlainTextWithLinks(
                    showTranslated
                      ? transMode === 'bilingual' && detail.text_body
                        ? `${detail.text_body}\n\n──────── ${
                            targetTranslateLang === 'en'
                              ? tr('英文译文', 'English Translation')
                              : tr('中文译文', 'Chinese Translation')
                          } ────────\n\n${translatedBody}`
                        : translatedBody ||
                          tr('（无纯文本译文）', '(No plain-text translation)')
                      : detail.text_body ||
                        tr(
                          '（此邮件无纯文本内容）',
                          '(No plain-text content in this message)'
                        )
                  ).map((seg, idx) =>
                    seg.type === 'link' && seg.href ? (
                      <a
                        key={idx}
                        href={seg.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-tg-accent-ink dark:text-tg-accent-soft underline underline-offset-2 hover:text-tg-accent-hover dark:hover:text-tg-accent-bright break-all"
                      >
                        {seg.text}
                      </a>
                    ) : (
                      <React.Fragment key={idx}>{seg.text}</React.Fragment>
                    )
                  )}
                </pre>
              )}
            </div>
          );
        })()}
      </div>

      <AttachmentPreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
      />
    </main>
  );
};
