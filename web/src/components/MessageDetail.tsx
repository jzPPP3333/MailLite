import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
  Link2,
  ExternalLink,
  MoreHorizontal,
  Reply,
  ReplyAll,
  Forward,
  Eye,
  Sun,
  Moon,
} from 'lucide-react';
import {
  api,
  copyText,
  formatBytes,
  type Attachment,
  type MessageDetail as MessageDetailType,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { buildMailSandboxUrl } from '../hooks/useMailTranslation';
import { useI18n } from '../i18n';
import {
  useMailDisplayPrefs,
  type DefaultMailBodyMode,
} from '../mailPrefs';
import type { ResolvedTheme } from '../theme';
import { NativeRichMailBody } from '../tg/NativeRichMailBody';
import {
  AttachmentPreviewModal,
  getAttachmentPreviewKind,
  type PreviewAttachmentTarget,
} from './AttachmentPreviewModal';
import { MailSandboxFrame } from './MailSandboxFrame';

function parseRecipientEmails(raw?: string): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[,;]+/)) {
    const t = part.trim();
    if (!t) continue;
    const m = t.match(/<([^<>@\s]+@[^<>@\s]+)>/);
    const addr = (m ? m[1] : t.replace(/^["']+|["']+$/g, '')).trim();
    if (addr.includes('@')) {
      const low = addr.toLowerCase();
      if (!seen.has(low)) {
        seen.add(low);
        out.push(addr);
      }
    }
  }
  return out;
}

function hasMultipleReplyRecipients(detail: MessageDetailType): boolean {
  if (Boolean(detail.cc_address && detail.cc_address.trim())) return true;
  const self = (detail.account_email || '').trim().toLowerCase();
  const toAddrs = parseRecipientEmails(detail.to_address).filter(
    (a) => a.toLowerCase() !== self
  );
  if (detail.direction === 'outbound') {
    return toAddrs.length > 1;
  }
  const sender = (detail.from_address || '').trim().toLowerCase();
  return toAddrs.some((a) => a.toLowerCase() !== sender);
}

interface MessageDetailProps {
  detail: MessageDetailType | null;
  loading: boolean;
  resolvedTheme: ResolvedTheme;
  onBackMobile: () => void;
  onOpenPalette?: () => void;
  onToggleRead: (detail: MessageDetailType) => void;
  onToggleStar: (detail: MessageDetailType) => void;
  onDelete: (detail: MessageDetailType) => void;
  onReply?: (detail: MessageDetailType) => void;
  onReplyAll?: (detail: MessageDetailType) => void;
  onForward?: (detail: MessageDetailType) => void;
}

export const MessageDetail: React.FC<MessageDetailProps> = ({
  detail,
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
}) => {
  const { isEn, tr } = useI18n();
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
  const [forceLightMail, setForceLightMail] = useState(
    defaultBodyMode === 'original'
  );
  const [allowRemoteImages, setAllowRemoteImages] = useState<boolean>(
    defaultAllowRemoteImages
  );
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [previewTarget, setPreviewTarget] =
    useState<PreviewAttachmentTarget | null>(null);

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
  const [trackedDetailId, setTrackedDetailId] = useState<number | null>(
    detail?.id ?? null
  );
  const [showInitialLoading, setShowInitialLoading] = useState(false);

  // 渲染期同步对齐新邮件状态，避免 useEffect 晚一帧重置造成二次渲染闪烁
  if ((detail?.id ?? null) !== trackedDetailId) {
    setTrackedDetailId(detail?.id ?? null);
    setShowTranslated(false);
    setTranslating(false);
    setTranslateErr('');
    setBodyMode(defaultBodyMode);
    setForceLightMail(defaultBodyMode === 'original');
    setAllowRemoteImages(defaultAllowRemoteImages);
    setTranslatedSubject(detail?.translated_subject || '');
    setTranslatedBody(detail?.translated_body || '');
    setTranslatedHTML(detail?.translated_html || '');
    setHasTranslatedHTML(Boolean(detail?.has_translated_html));
    setTransRev(0);
    setCopiedOTP(false);
    setCopiedVerify(false);
    setMoreMenuOpen(false);
  }

  useLayoutEffect(() => {
    if (richScrollRef.current) {
      richScrollRef.current.scrollTop = 0;
    }
  }, [detail?.id, bodyMode]);

  useEffect(() => {
    setBodyMode(defaultBodyMode);
    setForceLightMail(defaultBodyMode === 'original');
  }, [defaultBodyMode]);

  useEffect(() => {
    setAllowRemoteImages(defaultAllowRemoteImages);
  }, [defaultAllowRemoteImages]);

  useEffect(() => {
    translateReqSeqRef.current++;
  }, [detail?.id]);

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
    }, 120);
    return () => window.clearTimeout(timer);
  }, [loading, detail]);

  if (loading && !detail && showInitialLoading) {
    return (
      <main className="flex-1 bg-slate-50 dark:bg-slate-950 flex items-center justify-center text-xs text-slate-400 dark:text-slate-500 h-full">
        {tr('正在读取邮件正文...', 'Loading message...')}
      </main>
    );
  }

  if (!detail) {
    return (
      <main className="flex-1 bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center text-slate-400 dark:text-slate-500 select-none h-full px-6 text-center">
        <MailOpen className="w-12 h-12 text-slate-300 dark:text-slate-700 mb-3 stroke-[1.2]" />
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
          {tr('选择一封邮件查看详情', 'Select a message to read')}
        </p>
        <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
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
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-400 dark:text-slate-500">
          {onOpenPalette ? (
            <button
              type="button"
              onClick={onOpenPalette}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700 shadow-2xs transition-colors cursor-pointer"
            >
              <kbd className="font-mono text-[10px] px-1 py-[1px] rounded bg-slate-100 dark:bg-slate-800">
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

  const downloadableAttachments = detail.attachments.filter((a) => !a.is_inline);
  const effectiveMailDark = resolvedTheme === 'dark' && !forceLightMail;
  const showReplyAllItem = !IS_LITE_EDITION && hasMultipleReplyRecipients(detail);

  const handleCopyCode = async () => {
    if (!detail.otp_code) return;
    await copyText(detail.otp_code);
    setCopiedOTP(true);
    setTimeout(() => setCopiedOTP(false), 1800);
  };

  const handleToggleTranslate = async (force = false) => {
    if (IS_LITE_EDITION) return;
    if (!force && showTranslated) {
      setShowTranslated(false);
      return;
    }
    const readyCached =
      (Boolean(detail.html_body) ? hasTranslatedHTML : Boolean(translatedBody)) ||
      (!detail.html_body && Boolean(translatedSubject));

    if (!force && readyCached) {
      setShowTranslated(true);
      return;
    }

    const reqSeq = ++translateReqSeqRef.current;
    setTranslating(true);
    setTranslateErr('');
    try {
      const res = await api.translateMessage(detail.id, force);
      if (reqSeq !== translateReqSeqRef.current) return;
      setTranslatedSubject(res.translated_subject || '');
      setTranslatedBody(res.translated_body || '');
      setTranslatedHTML(res.translated_html || '');
      setHasTranslatedHTML(Boolean(res.has_translated_html));
      setTransRev((r) => r + 1);
      setShowTranslated(true);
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
    const kind = getAttachmentPreviewKind(att);
    if (kind) {
      e.preventDefault();
      setPreviewTarget({ messageId: detail.id, attachment: att });
    }
  };

  const iframeSrc = buildMailSandboxUrl({
    messageId: detail.id,
    translatedMode: showTranslated ? transMode : 'off',
    transRev,
    dark: effectiveMailDark,
    allowRemoteImages,
  });

  const iconBtnCls =
    'p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer';

  return (
    <main className="flex-1 bg-slate-50 dark:bg-slate-950 flex flex-col min-w-0 h-full safe-area-top safe-area-bottom">
      {/* 极简瘦身顶部工具栏：仅常驻高频操作 + ⋯ 更多渐进式披露菜单 */}
      <div className="h-14 px-3 md:px-6 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            className="md:hidden inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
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
                  onClick={() => onReply(detail)}
                  title={tr('回复此邮件 (R)', 'Reply (R)')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white shadow-2xs transition-colors cursor-pointer"
                >
                  <Reply className="w-3.5 h-3.5" />
                  <span>{tr('回复', 'Reply')}</span>
                </button>
              )}

              <button
                type="button"
                disabled={translating}
                onClick={() => handleToggleTranslate(false)}
                title={
                  showTranslated
                    ? tr('切回原文（在 ⋯ 菜单可切双语对照）', 'Show original (Bilingual mode in ⋯ menu)')
                    : tr('一键保留排版译为中文', 'Translate to Chinese')
                }
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  showTranslated
                    ? 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-500/20 dark:text-blue-200 dark:border-blue-500/40'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-900 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-800'
                }`}
              >
                {translating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Languages className="w-3.5 h-3.5" />
                )}
                <span>{tr('译', 'Translate')}</span>
              </button>

              <div className="w-px h-4 bg-slate-200 dark:bg-slate-800 mx-0.5" />

              <button
                type="button"
                onClick={() => onToggleStar(detail)}
                title={
                  detail.is_starred
                    ? tr('取消星标 (S)', 'Unstar (S)')
                    : tr('加星标 (S)', 'Star (S)')
                }
                aria-label={detail.is_starred ? tr('取消星标', 'Unstar') : tr('加星标', 'Star')}
                className={iconBtnCls}
              >
                <Star
                  className={`w-4 h-4 ${
                    detail.is_starred ? 'fill-amber-400 text-amber-400' : ''
                  }`}
                />
              </button>

              <button
                type="button"
                onClick={() => onToggleRead(detail)}
                title={
                  detail.is_read
                    ? tr('标为未读 (U)', 'Mark Unread (U)')
                    : tr('标为已读 (U)', 'Mark Read (U)')
                }
                aria-label={
                  detail.is_read
                    ? tr('标为未读', 'Mark Unread')
                    : tr('标为已读', 'Mark Read')
                }
                className={iconBtnCls}
              >
                {detail.is_read ? (
                  <Mail className="w-4 h-4" />
                ) : (
                  <MailOpen className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                )}
              </button>

              <button
                type="button"
                onClick={() => onDelete(detail)}
                title={tr('删除 (#)', 'Delete (#)')}
                aria-label={tr('删除', 'Delete')}
                className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors shrink-0 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onToggleRead(detail)}
                title={
                  detail.is_read
                    ? tr('标为未读 (U)', 'Mark Unread (U)')
                    : tr('标为已读 (U)', 'Mark Read (U)')
                }
                aria-label={
                  detail.is_read
                    ? tr('标为未读', 'Mark Unread')
                    : tr('标为已读', 'Mark Read')
                }
                className={iconBtnCls}
              >
                {detail.is_read ? (
                  <Mail className="w-4 h-4" />
                ) : (
                  <MailOpen className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                )}
              </button>

              <button
                type="button"
                onClick={() => onToggleStar(detail)}
                title={
                  detail.is_starred
                    ? tr('取消星标 (S)', 'Unstar (S)')
                    : tr('加星标 (S)', 'Star (S)')
                }
                aria-label={detail.is_starred ? tr('取消星标', 'Unstar') : tr('加星标', 'Star')}
                className={iconBtnCls}
              >
                <Star
                  className={`w-4 h-4 ${
                    detail.is_starred ? 'fill-amber-400 text-amber-400' : ''
                  }`}
                />
              </button>

              <button
                type="button"
                onClick={() => onDelete(detail)}
                title={tr('删除 (#)', 'Delete (#)')}
                aria-label={tr('删除', 'Delete')}
                className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors shrink-0 cursor-pointer"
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
                  ? 'bg-slate-200/80 text-slate-900 dark:bg-slate-800 dark:text-white'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {moreMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-64 rounded-2xl tg-mac-menu p-2 z-40 text-xs text-slate-700 dark:text-slate-200 space-y-1.5 select-none tg-pop-in">
                {/* Full 版发信扩展项：回复全部 / 转发 */}
                {!IS_LITE_EDITION && (showReplyAllItem || onForward) && (
                  <>
                    <div className="space-y-0.5">
                      {showReplyAllItem && onReplyAll && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            onReplyAll(detail);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-2 font-medium">
                            <ReplyAll className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                            <span>{tr('回复全部', 'Reply All')}</span>
                          </span>
                          <kbd className="text-[10px] font-mono text-slate-400">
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
                          className="w-full px-2.5 py-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-2 font-medium">
                            <Forward className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                            <span>{tr('转发邮件', 'Forward')}</span>
                          </span>
                          <kbd className="text-[10px] font-mono text-slate-400">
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
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 px-1">
                    {tr('阅读排版', 'Reading Layout')}
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-white/8">
                    <button
                      type="button"
                      onClick={() => {
                        setBodyMode('rich');
                        setForceLightMail(false);
                      }}
                      className={`py-1 px-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                        bodyMode === 'rich'
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Code2 className="w-3 h-3 shrink-0" />
                      <span className="truncate">{tr('富文本', 'Rich')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBodyMode('original');
                        setForceLightMail(true);
                      }}
                      className={`py-1 px-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                        bodyMode === 'original'
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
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
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <FileText className="w-3 h-3 shrink-0" />
                      <span className="truncate">{tr('纯文本', 'Plain')}</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setDefaultBodyMode(bodyMode)}
                    className="w-full px-1.5 py-1 rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
                  >
                    <span>{tr('设为默认排版', 'Set as default layout')}</span>
                    <span
                      className={`w-4 h-4 rounded flex items-center justify-center border ${
                        defaultBodyMode === bodyMode
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'border-slate-300 dark:border-slate-600'
                      }`}
                    >
                      {defaultBodyMode === bodyMode && (
                        <Check className="w-3 h-3" />
                      )}
                    </span>
                  </button>

                  {/* 暗色模式且为原信排版时：自适应暗色 / 原色白纸切换 */}
                  {resolvedTheme === 'dark' && bodyMode === 'original' && (
                    <div className="pt-0.5">
                      <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-white/8">
                        <button
                          type="button"
                          onClick={() => setForceLightMail(false)}
                          className={`py-1 px-2 rounded-lg text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer ${
                            !forceLightMail
                              ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                              : 'text-slate-500 dark:text-slate-400'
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
                              ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                              : 'text-slate-500 dark:text-slate-400'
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
                    className="w-full px-2.5 py-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2">
                      {allowRemoteImages ? (
                        <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
                      ) : (
                        <ImageIcon className="w-3.5 h-3.5 text-blue-500" />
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
                    className="w-full px-2.5 py-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
                  >
                    <span>
                      {tr('默认自动加载外链图片', 'Auto-load remote images')}
                    </span>
                    <span
                      className={`w-4 h-4 rounded flex items-center justify-center border ${
                        defaultAllowRemoteImages
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'border-slate-300 dark:border-slate-600'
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
                      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 px-1">
                        {tr('翻译模式', 'Translation View')}
                      </div>
                      <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-white/8">
                        <button
                          type="button"
                          onClick={() => setTransMode('zh')}
                          className={`py-1 px-2 rounded-lg text-[11px] font-medium cursor-pointer ${
                            transMode === 'zh'
                              ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-white shadow-2xs'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {tr('仅看译文', 'Translated')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setTransMode('bilingual')}
                          className={`py-1 px-2 rounded-lg text-[11px] font-medium cursor-pointer ${
                            transMode === 'bilingual'
                              ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-white shadow-2xs'
                              : 'text-slate-500 dark:text-slate-400'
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
                        className="w-full px-2 py-1 rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 flex items-center gap-2 text-[11px] text-blue-600 dark:text-blue-400 cursor-pointer"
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
                  href={api.getRawMessageUrl(detail.id)}
                  download
                  onClick={() => setMoreMenuOpen(false)}
                  className="w-full px-2.5 py-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-white/10 flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200 transition-colors"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                  <span>{tr('导出原信 (.eml)', 'Export Original (.eml)')}</span>
                </a>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 邮件头部信息卡 */}
      <div className="px-4 md:px-6 py-4 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0 space-y-3">
        <div>
          <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug break-words">
            {detail.subject || tr('（无主题）', '(No subject)')}
          </h1>
          {showTranslated && translatedSubject && (
            <div className="mt-1.5 flex items-start justify-between gap-2 text-sm text-blue-900 dark:text-blue-200 bg-blue-50/80 dark:bg-blue-950/50 border border-blue-100 dark:border-blue-800/60 px-3 py-1.5 rounded-lg">
              <div className="flex items-start gap-2 min-w-0">
                <Languages className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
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
                  className="text-blue-700/80 hover:text-blue-900 dark:text-blue-300 dark:hover:text-blue-100 font-medium cursor-pointer"
                >
                  {transMode === 'bilingual'
                    ? tr('双语', 'Bilingual')
                    : tr('译文', 'Translated')}
                </button>
              </div>
            </div>
          )}
        </div>

        {translateErr && (
          <div className="px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-xs text-rose-700 dark:text-rose-300">
            {translateErr}
          </div>
        )}

        <div className="flex flex-wrap items-start justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <div className="space-y-0.5 min-w-0">
            <div className="truncate">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                {detail.from_name || detail.from_address}
              </span>
              {detail.from_name && detail.from_address && (
                <span className="text-slate-400 dark:text-slate-500 ml-1.5">
                  &lt;{detail.from_address}&gt;
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                {tr('收件人:', 'To:')}{' '}
                <strong className="font-medium text-blue-700 bg-blue-50 dark:text-blue-300 dark:bg-blue-500/15 px-1.5 py-0.5 rounded">
                  {detail.account_email}
                </strong>
                {detail.to_address &&
                  detail.to_address.trim().toLowerCase() !==
                    detail.account_email.trim().toLowerCase() && (
                    <span className="ml-1 text-slate-500 dark:text-slate-400">
                      → {detail.to_address}
                    </span>
                  )}
              </span>
              {detail.mailbox && detail.mailbox.toUpperCase() !== 'INBOX' && (
                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium">
                  {detail.mailbox}
                </span>
              )}
              {detail.raw_size > 0 && (
                <span className="text-slate-400 dark:text-slate-500">
                  · {tr(`大小 ${formatBytes(detail.raw_size)}`, `Size ${formatBytes(detail.raw_size)}`)}
                </span>
              )}
            </div>
            {detail.cc_address && detail.cc_address.trim() && (
              <div className="text-[11px] text-slate-500 dark:text-slate-400 break-words">
                <span className="font-medium text-slate-600 dark:text-slate-300">
                  {tr('抄送 (Cc):', 'Cc:')}
                </span>{' '}
                <span>{detail.cc_address}</span>
              </div>
            )}
          </div>

          <div className="text-xs text-slate-400 dark:text-slate-500 tabular-nums">
            {new Date(detail.received_at).toLocaleString(
              isEn ? 'en-US' : 'zh-CN',
              {
                hour12: false,
              }
            )}
          </div>
        </div>

        {/* 醒目的验证码复制横幅 */}
        {detail.otp_code && (
          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/45 border border-emerald-200 dark:border-emerald-800/60">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <KeyRound className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-[11px] text-emerald-700 dark:text-emerald-300 font-medium">
                  {tr('自动识别到验证码', 'Verification Code Detected')}
                </div>
                <div className="text-base font-mono font-bold text-emerald-950 dark:text-emerald-100 tracking-wider truncate">
                  {detail.otp_code}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCopyCode}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors shrink-0 cursor-pointer"
            >
              {copiedOTP ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>{tr('已复制', 'Copied')}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>{tr('一键复制', 'Copy Code')}</span>
                </>
              )}
            </button>
          </div>
        )}

        {/* 识别到确认/激活链接快捷条 */}
        {detail.verify_url && /^https?:\/\//i.test(detail.verify_url.trim()) && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-blue-50/80 dark:bg-blue-950/40 border border-blue-200/80 dark:border-blue-800/60">
            <div className="flex items-center gap-2 min-w-0 text-xs text-blue-800 dark:text-blue-200 font-medium">
              <Link2 className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span className="truncate">
                {tr(
                  '自动识别到验证 / 激活确认链接',
                  'Verification / Activation Link Detected'
                )}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <a
                href={detail.verify_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
              >
                <span>{tr('打开确认链接', 'Open Link')}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              <button
                type="button"
                onClick={async () => {
                  await copyText(detail.verify_url!);
                  setCopiedVerify(true);
                  setTimeout(() => setCopiedVerify(false), 1800);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-xs font-medium cursor-pointer"
              >
                {copiedVerify ? (
                  <>
                    <Check className="w-3 h-3" />
                    <span>{tr('已复制', 'Copied')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>{tr('复制链接', 'Copy Link')}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* 附件卡片列表（图片/PDF 点击原生轻预览，右侧小图标支持一键直下） */}
        {downloadableAttachments.length > 0 && (
          <div className="pt-1 flex flex-wrap gap-2">
            {downloadableAttachments.map((att) => {
              const previewKind = getAttachmentPreviewKind(att);
              const downloadUrl = api.getAttachmentUrl(detail.id, att.id, false);
              return (
                <div
                  key={att.id}
                  className="inline-flex items-center rounded-lg bg-slate-100 hover:bg-slate-200/80 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 transition-colors overflow-hidden"
                >
                  <a
                    href={downloadUrl}
                    download={previewKind ? undefined : att.filename}
                    onClick={(e) => handleAttachmentClick(e, att)}
                    title={
                      previewKind
                        ? tr('点击预览附件', 'Click to preview')
                        : tr('点击下载附件', 'Click to download')
                    }
                    className="inline-flex items-center gap-2 pl-3 pr-2 py-1.5 cursor-pointer"
                  >
                    {previewKind ? (
                      <Eye className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                    ) : (
                      <Paperclip className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                    )}
                    <span className="max-w-[180px] truncate font-medium">
                      {att.filename}
                    </span>
                    <span className="text-[11px] text-slate-400 dark:text-slate-500">
                      ({att.size > 0 ? formatBytes(att.size) : tr('未知大小', 'Unknown size')})
                    </span>
                  </a>
                  <a
                    href={downloadUrl}
                    download={att.filename}
                    onClick={(e) => e.stopPropagation()}
                    title={tr('下载原文件', 'Download original file')}
                    aria-label={tr('下载原文件', 'Download original file')}
                    className="px-2 py-1.5 border-l border-slate-200/80 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-blue-600 dark:text-blue-400 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </a>
                </div>
              );
            })}
          </div>
        )}

        {/* 仅在当前屏蔽外链图片时展示恢复加载提示条 */}
        {viewMode === 'html' && detail.has_remote_images && !allowRemoteImages && (
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-100/80 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80 text-xs">
            <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 min-w-0">
              <ShieldCheck className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              <span className="truncate">
                {tr(
                  '已屏蔽本封邮件的外部图片，点击右侧可恢复显示',
                  'External images are blocked for this email'
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setAllowRemoteImages(true)}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 font-medium cursor-pointer"
            >
              <ImageIcon className="w-3 h-3" />
              <span>{tr('显示图片', 'Load Images')}</span>
            </button>
          </div>
        )}
      </div>

      {/* 正文内容区 */}
      <div className="flex-1 p-3 md:p-4 overflow-hidden flex flex-col">
        {(() => {
          const needsBilingualSandbox =
            bodyMode === 'rich' &&
            showTranslated &&
            transMode === 'bilingual' &&
            Boolean(detail.html_body);
          const useOriginalSandbox =
            bodyMode === 'original' || needsBilingualSandbox;

          if (useOriginalSandbox) {
            return (
              <MailSandboxFrame
                frameKey={`${detail.id}-${showTranslated ? transMode : 'orig'}-${transRev}-${
                  effectiveMailDark ? 'dark' : 'light'
                }-${allowRemoteImages ? 'img1' : 'img0'}`}
                title={`message-${detail.id}`}
                src={iframeSrc}
                dark={effectiveMailDark}
              />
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
              className="w-full flex-1 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 overflow-y-auto"
            >
              {activeRichHTML ? (
                <NativeRichMailBody
                  messageId={detail.id}
                  html={activeRichHTML}
                  variant="rich"
                  attachments={detail.attachments}
                  resolvedTheme={resolvedTheme}
                  allowRemoteImages={allowRemoteImages}
                  collapsible={false}
                />
              ) : (
                <pre className="whitespace-pre-wrap break-words font-sans text-sm text-slate-800 dark:text-slate-200 leading-relaxed">
                  {showTranslated
                    ? transMode === 'bilingual' && detail.text_body
                      ? `${detail.text_body}\n\n──────── ${tr('中文译文', 'Translation')} ────────\n\n${translatedBody}`
                      : translatedBody ||
                        tr('（无纯文本译文）', '(No plain-text translation)')
                    : detail.text_body ||
                      tr(
                        '（此邮件无纯文本内容）',
                        '(No plain-text content in this message)'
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
