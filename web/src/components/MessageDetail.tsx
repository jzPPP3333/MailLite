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
  Sun,
  Moon,
  Clock,
  ListTodo,
  CalendarPlus,
  Filter,
} from 'lucide-react';
import {
  api,
  copyText,
  formatBytes,
  type Account,
  type MessageDetail as MessageDetailType,
  type MessageSummary,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useAnimeSlidingPill } from '../hooks/useAnimeMotion';
import { buildMailSandboxUrl } from '../hooks/useMailSandboxUrl';
import { useI18n } from '../i18n';
import { MessageActionBanner } from './actions/MessageActionBanner';
import {
  handleRawMessageExportClick,
  useIsHostApp,
} from '../platform/bridge';
import {
  resolveInitialMailRemoteMode,
  useMailDisplayPrefs,
  type DefaultMailBodyMode,
  type RemoteImagePolicy,
} from '../mailPrefs';
import type { ResolvedTheme } from '../theme';
import {
  runPaperRevealAnimation,
  triggerMicroFeedback,
} from '../utils/animeMotion';
import {
  formatSmartActionButtonLabel,
  resolveSmartMailActionLink,
  splitPlainTextWithLinks,
} from '../utils/mailActionLink';
import { isOfficialFeedbackEmail } from '../utils/officialFeedback';
import {
  extractDistinctRecipientTarget,
  extractEmailAddresses,
  resolveMailRouteDisplay,
} from '../utils/mailRouteDisplay';
import { computeOTPFreshness } from '../utils/aliasGenerator';
import {
  detectMailTargetLang,
  isStaleSameLangTranslation,
} from '../utils/mailLanguage';
import {
  canMessageReplyAll,
} from '../utils/mailReply';
import { NativeRichMailBody } from '../tg/NativeRichMailBody';
import {
  AttachmentPreviewModal,
  type PreviewAttachmentTarget,
} from './AttachmentPreviewModal';
import { MailSandboxFrame } from './MailSandboxFrame';
import {
  ATTACHMENT_THUMB_HEIGHT_PRESETS,
  resolveAttachmentThumbPresetKey,
} from '../utils/attachmentPreview';
import { MessageAttachmentTray } from './MessageAttachmentTray';
import { SenderAvatar } from './SenderAvatar';
import { EmptyStageMood } from './EmptyStageMood';
import { formatOtpDisplayCode } from '../utils/classicScope';
import type { ClassicDetailViewMode } from '../utils/classicContactView';
import type { ClassicLayoutStyle } from '../utils/classicLayoutPrefs';
import { resolveOneClickUnsubscribeEndpoint } from '../utils/mailUnsubscribe';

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
  layoutStyle?: ClassicLayoutStyle;
  unreadCount?: number;
  accountCount?: number;
  accounts?: Account[];
  onBackMobile: () => void;
  onOpenPalette?: () => void;
  onToggleRead: (msg: MessageSummary | MessageDetailType) => void;
  onToggleStar: (msg: MessageSummary | MessageDetailType) => void;
  onDelete: (msg: MessageSummary | MessageDetailType) => void;
  onReply?: (detail: MessageDetailType) => void;
  onReplyAll?: (detail: MessageDetailType) => void;
  onForward?: (detail: MessageDetailType) => void;
  onViewContactMessages?: (contact: {
    senderKey: string;
    senderName: string;
    senderAddress: string;
  }) => void;
  onUnblockSender?: (senderKey: string) => void;
  /** 打开「稍后处理」改期弹层 */
  onOpenSnooze?: (messageId: number) => void;
  /** 取消稍后处理并立即回流 */
  onClearSnooze?: (messageId: number) => void | Promise<void>;
  /** 将当前邮件一键转为待办 (T) */
  onConvertToTask?: (messageId: number) => void;
  /** 将当前邮件一键加入日程 */
  onAddToCalendar?: (messageId: number) => void;
  /** 外部刷新信号（SSE actions_changed / 局部操作后自增） */
  actionRefreshTick?: number;
  onTranslationUpdated?: (messageId: number, patch: MailTranslationPatch) => void;
  detailViewMode?: ClassicDetailViewMode;
  onChangeDetailViewMode?: (mode: ClassicDetailViewMode) => void;
  contactMessageCount?: number;
  /** 列表已有邮件、空态仅为自动选中前的瞬时占位时，跳过空态重动画初始化 */
  moodMotionDeferred?: boolean;
  onDiagnoseOTP?: (msgId: number) => void;
  onFilterByAddress?: (address: string) => void;
}

export const MessageDetail: React.FC<MessageDetailProps> = React.memo(({
  detail,
  pendingSummary = null,
  loading,
  resolvedTheme,
  layoutStyle = 'floating-paper',
  unreadCount,
  accountCount,
  accounts,
  onBackMobile,
  onOpenPalette,
  onToggleRead,
  onToggleStar,
  onDelete,
  onReply,
  onReplyAll,
  onForward,
  onViewContactMessages,
  onUnblockSender,
  onOpenSnooze,
  onClearSnooze,
  onConvertToTask,
  onAddToCalendar,
  actionRefreshTick = 0,
  onTranslationUpdated,
  detailViewMode = 'single',
  onChangeDetailViewMode,
  contactMessageCount,
  moodMotionDeferred = false,
  onDiagnoseOTP,
  onFilterByAddress,
}) => {
  const { isEn, tr } = useI18n();
  const hostApp = useIsHostApp();
  const {
    defaultBodyMode,
    remoteImagePolicy,
    attachmentThumbHeight,
    setDefaultBodyMode,
    setRemoteImagePolicy,
    setAttachmentThumbHeight,
  } = useMailDisplayPrefs();
  const activeThumbPreset = resolveAttachmentThumbPresetKey(attachmentThumbHeight);
  const [bodyMode, setBodyMode] = useState<DefaultMailBodyMode>(defaultBodyMode);
  const viewMode: 'html' | 'text' = bodyMode === 'plain' ? 'text' : 'html';
  const [copiedOTP, setCopiedOTP] = useState(false);
  const [copiedVerify, setCopiedVerify] = useState(false);
  const [copiedSubaddress, setCopiedSubaddress] = useState(false);
  const [forceLightMail, setForceLightMail] = useState(false);
  const [trackedResolvedTheme, setTrackedResolvedTheme] =
    useState<ResolvedTheme>(resolvedTheme);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [unsubscribeBusy, setUnsubscribeBusy] = useState(false);
  const [unsubscribeFeedback, setUnsubscribeFeedback] = useState<{
    tone: 'ok' | 'err';
    text: string;
  } | null>(null);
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
  const stageRef = useRef<HTMLDivElement | null>(null);
  const prevRevealedDetailIdRef = useRef<number | null>(detail?.id ?? null);
  const richScrollRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const activeMail: MessageDetailType | MessageSummary | null =
    detail || pendingSummary;
  const oneClickUnsubscribeEndpoint = useMemo(
    () =>
      detail
        ? resolveOneClickUnsubscribeEndpoint(
            detail.list_unsubscribe,
            detail.list_unsubscribe_post
          )
        : null,
    [detail?.list_unsubscribe, detail?.list_unsubscribe_post]
  );
  const accountProxyMode =
    detail?.account_proxy_mode ||
    pendingSummary?.account_proxy_mode ||
    accounts?.find((a) => a.id === (detail?.account_id ?? pendingSummary?.account_id))
      ?.proxy_mode ||
    '';
  const isCustomProxyAccount =
    accountProxyMode.trim().toLowerCase() === 'custom';
  const [remoteImageMode, setRemoteImageMode] = useState<
    'strict' | 'smart' | 'always' | 'proxy'
  >(() => resolveInitialMailRemoteMode(remoteImagePolicy, accountProxyMode));
  const allowRemoteImages = remoteImageMode !== 'strict';
  const [mediaStats, setMediaStats] = useState({
    externalTotal: 0,
    externalLoaded: 0,
    trackersBlocked: 0,
    viaProxy: false,
  });
  const [mediaStatsReported, setMediaStatsReported] = useState(false);
  const handleRemoteMediaStats = React.useCallback(
    (stats: {
      externalTotal: number;
      externalLoaded: number;
      trackersBlocked: number;
      viaProxy: boolean;
    }) => {
      setMediaStats(stats);
      setMediaStatsReported(true);
    },
    []
  );
  const detailModePill = useAnimeSlidingPill<HTMLDivElement>(
    onChangeDetailViewMode ? detailViewMode : null,
    `${isEn ? 'en' : 'zh'}:${contactMessageCount ?? 0}:${Boolean(activeMail)}`
  );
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
      setRemoteImageMode(
        resolveInitialMailRemoteMode(remoteImagePolicy, accountProxyMode)
      );
      setMediaStats({
        externalTotal: 0,
        externalLoaded: 0,
        trackersBlocked: 0,
        viaProxy: false,
      });
      setMediaStatsReported(false);
      setTransRev(0);
      setCopiedOTP(false);
      setCopiedVerify(false);
      setCopiedSubaddress(false);
      setMoreMenuOpen(false);
      setPreviewTarget(null);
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

  // 首次挂载正文区默认就在顶部：跳过 scrollTop 写入，避免在经典三栏整树刚挂载时触发强制同步布局
  const detailScrollResetKeyRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const nextScrollResetKey = `${activeMail?.id ?? ''}:${bodyMode}`;
    if (detailScrollResetKeyRef.current === null) {
      detailScrollResetKeyRef.current = nextScrollResetKey;
      return;
    }
    if (detailScrollResetKeyRef.current === nextScrollResetKey) return;
    detailScrollResetKeyRef.current = nextScrollResetKey;
    if (richScrollRef.current) {
      richScrollRef.current.scrollTop = 0;
    }
  }, [activeMail?.id, bodyMode]);

  useLayoutEffect(() => {
    const currentId = detail?.id ?? null;
    if (!currentId) {
      prevRevealedDetailIdRef.current = null;
      return;
    }
    if (prevRevealedDetailIdRef.current === currentId) return;
    prevRevealedDetailIdRef.current = currentId;
    const handle = runPaperRevealAnimation(
      stageRef.current,
      'classic-mail-detail'
    );
    return () => handle.cancel();
  }, [detail?.id]);

  useEffect(() => {
    setBodyMode(defaultBodyMode);
    setForceLightMail(false);
  }, [defaultBodyMode]);

  useEffect(() => {
    if (isCustomProxyAccount) {
      setRemoteImageMode((prev) => (prev === 'proxy' ? 'proxy' : 'strict'));
    } else {
      setRemoteImageMode(
        resolveInitialMailRemoteMode(remoteImagePolicy, accountProxyMode)
      );
    }
    setMediaStats({
      externalTotal: 0,
      externalLoaded: 0,
      trackersBlocked: 0,
      viaProxy: false,
    });
    setMediaStatsReported(false);
  }, [remoteImagePolicy, isCustomProxyAccount, accountProxyMode]);

  useEffect(() => {
    translateReqSeqRef.current++;
  }, [activeMail?.id]);

  // 点击外部或按 Esc 关闭 ⋯ 更多浮层菜单（拦截 Esc 防止误退阅读视图）
  useEffect(() => {
    setUnsubscribeBusy(false);
    setUnsubscribeFeedback(null);
  }, [detail?.id]);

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

  const isTriIslands = layoutStyle === 'tri-islands';
  const islandShellCls = isTriIslands
    ? 'classic-detail-island flex-1 min-h-0 overflow-hidden bg-white dark:bg-tg-canvas md:rounded-2xl md:border md:border-[#dce1e9] md:dark:border-white/[0.10] md:shadow-2xs md:dark:shadow-[0_2px_14px_rgba(0,0,0,0.42)]'
    : 'classic-detail-island flex-1 min-h-0 overflow-hidden bg-white dark:bg-[#1F1F23] md:rounded-[14px] md:border md:border-black/[0.075] md:dark:border-white/[0.085] md:shadow-[0_1px_2px_rgba(24,24,27,0.04),0_12px_30px_rgba(24,24,27,0.05)] md:dark:shadow-[0_4px_24px_rgba(0,0,0,0.48)]';

  if (loading && !activeMail && showInitialLoading) {
    return (
      <main className={`${islandShellCls} flex items-center justify-center text-xs text-slate-400 dark:text-tg-faint h-full relative`}>
        <div className="hidden md:block absolute inset-x-0 top-0 h-14 z-20 desktop-drag-region" />
        {tr('正在读取邮件正文...', 'Loading message...')}
      </main>
    );
  }

  if (!activeMail) {
    return (
      <main className={`${islandShellCls} flex flex-col items-center ${IS_LITE_EDITION ? 'justify-center' : ''} text-slate-400 dark:text-tg-faint select-none h-full px-6 text-center relative`}>
        <div className="hidden md:block absolute inset-x-0 top-0 h-14 z-20 desktop-drag-region" />
        {IS_LITE_EDITION ? (
          <div className="relative z-10 flex flex-col items-center gap-2 max-w-xs">
            <div className="w-11 h-11 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] flex items-center justify-center text-slate-400 dark:text-tg-muted">
              <MailOpen className="w-5 h-5" />
            </div>
            <p className="text-sm font-medium text-slate-600 dark:text-tg-text">
              {accountCount === 0
                ? tr('尚未添加邮箱', 'No mailboxes yet')
                : (unreadCount ?? 0) > 0
                ? tr(`还有 ${unreadCount ?? 0} 封未读邮件`, `${unreadCount ?? 0} unread emails`)
                : tr('选择一封邮件查看详情', 'Select an email to read')}
            </p>
            {onOpenPalette && (
              <button
                type="button"
                onClick={onOpenPalette}
                className="mt-1 px-2.5 py-1 rounded-lg bg-black/[0.045] hover:bg-black/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] text-[11px] font-medium text-slate-500 dark:text-tg-muted transition-colors cursor-pointer"
              >
                {tr('按 ⌘K 搜索或切换视图', 'Press ⌘K to search or switch view')}
              </button>
            )}
          </div>
        ) : (
          <EmptyStageMood
            variant="classic"
            unreadCount={unreadCount}
            accountCount={accountCount}
            onOpenPalette={onOpenPalette}
            motionDeferred={moodMotionDeferred}
          />
        )}
      </main>
    );
  }

  const downloadableAttachments = detail
    ? detail.attachments.filter((a) => !a.is_inline)
    : [];
  const effectiveMailDark = resolvedTheme === 'dark' && !forceLightMail;
  const effectiveRemoteImageMode = IS_LITE_EDITION ? 'strict' : remoteImageMode;
  const effectiveAllowRemoteImages = !IS_LITE_EDITION && allowRemoteImages;
  const showReplyAllItem = Boolean(
    !IS_LITE_EDITION && detail && canMessageReplyAll(detail, { accounts })
  );
  const distinctSubaddress = IS_LITE_EDITION
    ? extractDistinctRecipientTarget(
        activeMail.account_email,
        activeMail.to_address
      )
    : '';
  const otpFreshness =
    IS_LITE_EDITION && activeMail.otp_code
      ? computeOTPFreshness(activeMail.received_at, activeMail.otp_ttl_sec)
      : null;
  const handleCopySubaddress = async (
    e: React.MouseEvent<HTMLButtonElement>
  ) => {
    e.stopPropagation();
    if (!distinctSubaddress) return;
    triggerMicroFeedback(e.currentTarget, 'check');
    await copyText(distinctSubaddress);
    setCopiedSubaddress(true);
    window.setTimeout(() => setCopiedSubaddress(false), 1800);
  };

  const handleCopyCode = async (e: React.MouseEvent<HTMLElement>) => {
    if (!activeMail.otp_code) return;
    const btnEl = e.currentTarget;
    triggerMicroFeedback(btnEl, 'check');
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

  const iframeSrc = detail
    ? (() => {
        const base = buildMailSandboxUrl({
          messageId: detail.id,
          translatedMode: showTranslated ? transMode : 'off',
          transRev,
          dark: effectiveMailDark,
          allowRemoteImages: effectiveAllowRemoteImages,
          hostApp,
        });
        if (effectiveRemoteImageMode === 'strict') return base;
        // remote_img 支持 strict/smart/always/proxy；独立代理邮箱通过 proxy 走同源后端代拉取
        const sep = base.includes('?') ? '&' : '?';
        return `${base}${sep}remote_img=${effectiveRemoteImageMode}`;
      })()
    : '';

  const iconBtnCls =
    'p-1 @[360px]:p-1.5 rounded-lg text-[#66645E] dark:text-[#989690] hover:text-[#18181B] dark:hover:text-[#F4F3EF] hover:bg-black/[0.05] dark:hover:bg-white/[0.075] transition-colors shrink-0 cursor-pointer';

  return (
    <main className={`${islandShellCls} flex flex-col min-w-0 h-full safe-area-top safe-area-bottom`}>
      {/* 悬浮精装信纸顶栏：零蓝光实体键帽 + 克制高频单色线性图标 + ⋯ 更多渐进式披露菜单 */}
      <div
        className={`classic-detail-topbar classic-detail-surface @container relative z-30 ${
          isTriIslands
            ? 'h-14 bg-white dark:bg-tg-canvas border-b border-[#eef1f6] dark:border-white/[0.08]'
            : 'h-12.5 bg-white dark:bg-[#1F1F23] border-b border-black/[0.055] dark:border-white/[0.065]'
        } px-2 @[380px]:px-2.5 @[420px]:px-4 @[560px]:px-6 flex items-center justify-between gap-1 @[380px]:gap-1.5 @[420px]:gap-2 shrink-0 desktop-drag-region`}
      >
        <div className="flex items-center gap-1.5 @[420px]:gap-2 min-w-0 shrink-0">
          <button
            type="button"
            onClick={onBackMobile}
            title={tr('返回列表', 'Back to list')}
            aria-label={tr('返回列表', 'Back to list')}
            className="md:hidden inline-flex items-center gap-1 p-1.5 @[580px]:px-2 rounded-lg text-xs font-medium text-[#484641] dark:text-[#D4D2CC] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span className="hidden @[580px]:inline">{tr('返回', 'Back')}</span>
          </button>

          {onChangeDetailViewMode && (
            <div
              ref={detailModePill.containerRef}
              role="tablist"
              aria-label={tr('切换阅读模式', 'Switch reading mode')}
              className="relative inline-flex items-center p-0.5 rounded-[9px] bg-[#F2F1EC] dark:bg-white/[0.075] border border-black/[0.06] dark:border-white/[0.08] shrink-0 desktop-no-drag"
            >
              <span
                ref={detailModePill.pillRef}
                aria-hidden="true"
                className="anime-sliding-pill rounded-[7px] bg-white dark:bg-[#2C2C32] shadow-2xs"
              />
              <button
                type="button"
                role="tab"
                data-pill-key="single"
                aria-selected={detailViewMode === 'single'}
                data-classic-detail-mode="single"
                onClick={() => onChangeDetailViewMode('single')}
                className={`relative z-[1] whitespace-nowrap px-1.5 @[400px]:px-2 py-1 rounded-[7px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                  detailViewMode === 'single'
                    ? 'text-[#18181B] dark:text-[#F4F3EF]'
                    : 'text-[#6A6862] dark:text-[#989690] hover:text-[#18181B] dark:hover:text-white'
                }`}
              >
                {tr('单封', 'Single')}
              </button>
              <button
                type="button"
                role="tab"
                data-pill-key="thread"
                aria-selected={detailViewMode === 'thread'}
                data-classic-detail-mode="thread"
                onClick={() => onChangeDetailViewMode('thread')}
                title={tr(
                  '像 TeleMail 一样在右栏聚合查看此联系人的全部往来邮件',
                  'View all emails with this contact in a unified thread'
                )}
                className={`relative z-[1] whitespace-nowrap inline-flex items-center gap-1 px-1.5 @[400px]:px-2 py-1 rounded-[7px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                  detailViewMode === 'thread'
                    ? 'text-[#18181B] dark:text-[#F4F3EF]'
                    : 'text-[#6A6862] dark:text-[#989690] hover:text-[#18181B] dark:hover:text-white'
                }`}
              >
                <span>{tr('聚合', 'Thread')}</span>
                {typeof contactMessageCount === 'number' && contactMessageCount > 1 && (
                  <span className="hidden @[380px]:inline text-[10px] tabular-nums opacity-70">
                    {contactMessageCount}
                  </span>
                )}
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-0.5 @[420px]:gap-1 ml-auto shrink-0">
          {!IS_LITE_EDITION ? (
            <>
              {onReply && (
                <button
                  type="button"
                  disabled={!detail}
                  onClick={() => detail && onReply(detail)}
                  title={tr('回复此邮件 (R)', 'Reply (R)')}
                  aria-label={tr('回复此邮件', 'Reply')}
                  className="classic-outline-chip mh-pressable inline-flex items-center gap-1.5 px-1.5 @[360px]:px-2 @[460px]:px-3 py-1.5 rounded-[8px] text-xs font-medium bg-[#F4F3EE] hover:bg-[#EAE8E0] dark:bg-[#2A2A2F] dark:hover:bg-[#333339] border border-black/[0.08] dark:border-white/[0.10] disabled:opacity-50 text-[#1C1B19] dark:text-[#F2F1ED] shadow-[0_1px_1px_rgba(24,24,27,0.03)] transition-colors shrink-0 cursor-pointer disabled:cursor-wait"
                >
                  <Reply className="w-3.5 h-3.5 stroke-[1.85] shrink-0" />
                  <span className="hidden @[460px]:inline">{tr('回复', 'Reply')}</span>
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
                aria-label={
                  showTranslated
                    ? tr('切回原文', 'Show original')
                    : tr('翻译邮件', 'Translate email')
                }
                className={`inline-flex items-center gap-1 ${
                  isEn ? 'px-1.5 @[360px]:px-2 @[520px]:px-2.5' : 'px-1.5 @[360px]:px-2 @[460px]:px-2.5'
                } py-1.5 rounded-[8px] text-xs font-medium border transition-colors shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-wait ${
                  showTranslated
                    ? 'bg-[#1C1B19] text-white border-[#1C1B19] dark:bg-[#ECEAE3] dark:text-[#141416] dark:border-[#ECEAE3]'
                    : 'classic-outline-chip bg-white text-[#57554F] border-black/[0.08] hover:bg-[#F5F4F0] hover:text-[#1C1B19] dark:bg-transparent dark:text-[#B4B2AC] dark:border-white/[0.10] dark:hover:bg-white/[0.06] dark:hover:text-white'
                }`}
              >
                {translating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Languages className="w-3.5 h-3.5 stroke-[1.8] shrink-0" />
                )}
                <span className={isEn ? 'hidden @[520px]:inline' : 'hidden @[460px]:inline'}>
                  {tr('译', 'Translate')}
                </span>
              </button>

              <div className="hidden @[380px]:block w-px h-4 bg-black/[0.08] dark:bg-white/[0.09] mx-0.5 @[460px]:mx-1 shrink-0" />

              <button
                type="button"
                onClick={(e) => {
                  triggerMicroFeedback(e.currentTarget, 'star');
                  onToggleStar(activeMail);
                }}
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
                className="p-1 @[360px]:p-1.5 rounded-lg text-slate-500 dark:text-tg-muted hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors shrink-0 cursor-pointer"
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
                onClick={(e) => {
                  triggerMicroFeedback(e.currentTarget, 'star');
                  onToggleStar(activeMail);
                }}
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
                className="p-1 @[360px]:p-1.5 rounded-lg text-slate-500 dark:text-tg-muted hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors shrink-0 cursor-pointer"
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
              className={`p-1 @[360px]:p-1.5 rounded-lg transition-colors cursor-pointer ${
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

                {/* 行动快捷：稍后处理 (H) / 转为待办 (T) / 加入日程 */}
                {!IS_LITE_EDITION && detail && (onOpenSnooze || onConvertToTask || onAddToCalendar) && (
                  <>
                    <div className="space-y-0.5">
                      {onOpenSnooze && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            onOpenSnooze(detail.id);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-2 font-medium">
                            <Clock className="w-3.5 h-3.5 text-slate-500 dark:text-tg-muted" />
                            <span>{tr('稍后处理', 'Snooze')}</span>
                          </span>
                          <kbd className="text-[10px] font-mono text-slate-400 dark:text-tg-subtle">
                            H
                          </kbd>
                        </button>
                      )}
                      {onConvertToTask && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            onConvertToTask(detail.id);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-2 font-medium">
                            <ListTodo className="w-3.5 h-3.5 text-slate-500 dark:text-tg-muted" />
                            <span>{tr('转为待办', 'Convert to task')}</span>
                          </span>
                          <kbd className="text-[10px] font-mono text-slate-400 dark:text-tg-subtle">
                            T
                          </kbd>
                        </button>
                      )}
                      {onAddToCalendar && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            onAddToCalendar(detail.id);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-2 font-medium">
                            <CalendarPlus className="w-3.5 h-3.5 text-slate-500 dark:text-tg-muted" />
                            <span>{tr('加入日程', 'Add to calendar')}</span>
                          </span>
                        </button>
                      )}
                    </div>
                    <div className="h-px bg-slate-200/80 dark:bg-white/10 mx-1" />
                  </>
                )}

                {/* RFC 8058 一键退订：仅可信 DKIM pass 才可点击，非 pass 明确提示且不给绕过 */}
                {!IS_LITE_EDITION && detail && oneClickUnsubscribeEndpoint && (
                  <div className="space-y-1">
                    <div className="h-px bg-slate-200/80 dark:bg-white/10 mx-1" />
                    {detail.dkim_status === 'pass' ? (
                      <button
                        type="button"
                        disabled={unsubscribeBusy}
                        onClick={async () => {
                          if (unsubscribeBusy) return;
                          setUnsubscribeBusy(true);
                          setUnsubscribeFeedback(null);
                          try {
                            await api.unsubscribeMessage(detail.id, false);
                            setUnsubscribeFeedback({
                              tone: 'ok',
                              text: tr('已提交一键退订请求', 'One-click unsubscribe request sent'),
                            });
                          } catch (err) {
                            setUnsubscribeFeedback({
                              tone: 'err',
                              text:
                                err instanceof Error && err.message
                                  ? err.message
                                  : tr('退订失败，请稍后重试', 'Unsubscribe failed'),
                            });
                          } finally {
                            setUnsubscribeBusy(false);
                          }
                        }}
                        className="w-full px-2.5 py-1.5 rounded-xl text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        <span className="inline-flex items-center gap-2 font-medium">
                          {unsubscribeBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <ExternalLink className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {unsubscribeBusy
                              ? tr('正在退订…', 'Unsubscribing…')
                              : tr('一键退订', 'One-click unsubscribe')}
                          </span>
                        </span>
                      </button>
                    ) : (
                      <div className="px-2.5 py-1.5 rounded-xl bg-amber-50/80 dark:bg-amber-500/10 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
                        {tr(
                          '该邮件 DKIM 未通过可信验证，已禁用一键退订',
                          'DKIM verification not trusted — one-click unsubscribe disabled'
                        )}
                      </div>
                    )}
                    {unsubscribeFeedback && (
                      <div
                        className={`px-2.5 py-1 text-[11px] leading-relaxed ${
                          unsubscribeFeedback.tone === 'ok'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {unsubscribeFeedback.text}
                      </div>
                    )}
                  </div>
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

                {/* 隐私图片开关与全局默认策略（OnlyIn 极简版强制零外图，隐藏开关） */}
                {!IS_LITE_EDITION && (
                  <>
                    <div className="h-px bg-slate-200/80 dark:bg-white/10 mx-1" />
                    <div className="space-y-1">
                      {isCustomProxyAccount ? (
                        <button
                          type="button"
                          onClick={() =>
                            setRemoteImageMode((m) => (m === 'proxy' ? 'strict' : 'proxy'))
                          }
                          className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-2">
                            {remoteImageMode === 'proxy' ? (
                              <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
                            ) : (
                              <ImageIcon className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
                            )}
                            <span>
                              {remoteImageMode === 'proxy'
                                ? tr('重新屏蔽外链图片', 'Block external images again')
                                : tr('经账号代理加载图片', 'Load images via account proxy')}
                            </span>
                          </span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setRemoteImageMode((m) => (m === 'strict' ? 'always' : 'strict'))
                          }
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
                      )}
                      <div className="px-1.5 pt-1 space-y-1">
                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-tg-subtle px-1">
                          {tr('默认外链图片策略', 'Default image policy')}
                        </div>
                        <div
                          role="group"
                          aria-label={tr('默认外链图片策略', 'Default image policy')}
                          className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-white/[0.08]"
                        >
                          {(
                            [
                              ['strict', tr('严格全拦', 'Strict')],
                              ['smart', tr('智能拦追踪', 'Smart')],
                              ['always', tr('始终显示', 'Always')],
                            ] as Array<[RemoteImagePolicy, string]>
                          ).map(([policyKey, label]) => {
                            const active = remoteImagePolicy === policyKey;
                            return (
                              <button
                                key={policyKey}
                                type="button"
                                aria-pressed={active}
                                onClick={() => {
                                  setRemoteImagePolicy(policyKey);
                                  if (!isCustomProxyAccount) {
                                    setRemoteImageMode(policyKey);
                                  }
                                }}
                                className={`py-1 px-1 rounded-lg text-[10.5px] font-medium transition-colors cursor-pointer ${
                                  active
                                    ? 'bg-white dark:bg-tg-elevated-alt text-slate-900 dark:text-white shadow-2xs'
                                    : 'text-slate-500 dark:text-tg-muted hover:text-slate-900 dark:hover:text-white'
                                }`}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </>
                )}

                {/* 附件图片高度快捷调节（小 / 中 / 大，双向同步系统设置滑块） */}
                <div className="h-px bg-slate-200/80 dark:bg-white/10 mx-1" />
                <div className="px-1.5 py-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-tg-subtle">
                      {tr('图片高度', 'Image Height')}
                    </span>
                    <span className="text-[10.5px] font-mono tabular-nums text-slate-400 dark:text-tg-subtle">
                      {attachmentThumbHeight}px
                    </span>
                  </div>
                  <div
                    role="group"
                    aria-label={tr('图片高度', 'Image Height')}
                    className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-white/[0.08]"
                  >
                    {ATTACHMENT_THUMB_HEIGHT_PRESETS.map((preset) => {
                      const active = activeThumbPreset === preset.key;
                      const label =
                        preset.key === 'compact'
                          ? tr('小', 'Small')
                          : preset.key === 'standard'
                          ? tr('中', 'Medium')
                          : tr('大', 'Large');
                      return (
                        <button
                          key={preset.key}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setAttachmentThumbHeight(preset.height)}
                          title={`${label} · ${preset.height}px`}
                          className={`py-1 px-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center transition-colors cursor-pointer ${
                            active
                              ? 'bg-white dark:bg-tg-elevated-alt text-slate-900 dark:text-white shadow-2xs'
                              : 'text-slate-500 dark:text-tg-muted hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>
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

                {/* 诊断提码规则 */}
                {IS_LITE_EDITION && onDiagnoseOTP && (
                  <>
                    <div className="h-px bg-slate-200/80 dark:bg-white/10 mx-1" />
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onDiagnoseOTP(activeMail.id);
                      }}
                      title={tr(
                        '查看本封邮件的提码规则诊断详情',
                        'Inspect OTP extraction diagnosis for this message'
                      )}
                      className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center gap-2 font-medium text-slate-700 dark:text-tg-text transition-colors cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>{tr('诊断提码规则', 'Diagnose OTP extraction')}</span>
                    </button>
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
        const routeDisplay = resolveMailRouteDisplay(activeMail, tr);
        const isOutboundDetail = routeDisplay.isOutbound;
        const isFromFeedbackBot = routeDisplay.detail.senderIsFeedbackBot;
        const isToFeedbackBot = isOfficialFeedbackEmail(activeMail.to_address);
        const avatarAddr = isOutboundDetail ? activeMail.to_address : activeMail.from_address;
        const avatarLabel =
          (isOutboundDetail && isToFeedbackBot) || (!isOutboundDetail && isFromFeedbackBot)
            ? 'MailLite'
            : isOutboundDetail
            ? activeMail.to_address
            : activeMail.from_name;
        const hasRemoteImagesForHint = IS_LITE_EDITION
          ? Boolean(detail?.has_remote_images)
          : Boolean(detail?.has_remote_images) || mediaStats.externalTotal > 0;
        const showRemoteImgHint = Boolean(
          detail && viewMode === 'html' && hasRemoteImagesForHint
        );
        const showSmartStrip =
          Boolean(activeMail.otp_code) || Boolean(smartActionLink) || showRemoteImgHint;

        return (
          <div
            className={`classic-detail-surface px-5 md:px-7 pt-5 pb-4 ${
              isTriIslands
                ? 'bg-white dark:bg-tg-canvas border-b border-[#eef1f6] dark:border-white/[0.08]'
                : 'bg-white dark:bg-[#1F1F23] border-b border-black/[0.055] dark:border-white/[0.065]'
            } shrink-0 space-y-3.5`}
          >
            <h1
              data-privacy="content"
              className="text-[19px] md:text-[21px] font-bold tracking-[-0.02em] text-[#18181B] dark:text-[#F4F3EF] leading-[1.32] break-words"
            >
              {activeMail.subject || tr('（无主题）', '(No subject)')}
            </h1>

            <div className="flex items-start gap-3">
              {(() => {
                const contactKey = (
                  activeMail.sender_key ||
                  (isOutboundDetail ? activeMail.to_address : activeMail.from_address) ||
                  ''
                )
                  .trim()
                  .toLowerCase();
                const contactPayload = contactKey
                  ? {
                      senderKey: contactKey,
                      senderName: routeDisplay.detail.senderPrimary || contactKey,
                      senderAddress:
                        (isOutboundDetail
                          ? activeMail.to_address
                          : activeMail.from_address) || contactKey,
                    }
                  : null;
                return (
                  <button
                    type="button"
                    disabled={!onViewContactMessages || !contactPayload}
                    onClick={() => {
                      if (onViewContactMessages && contactPayload) {
                        onViewContactMessages(contactPayload);
                      }
                    }}
                    title={
                      onViewContactMessages && contactPayload
                        ? tr('点击查看此联系人的全部邮件', 'View all emails from this contact')
                        : undefined
                    }
                    className={`shrink-0 rounded-full ${
                      onViewContactMessages && contactPayload
                        ? 'cursor-pointer hover:opacity-85 transition-opacity'
                        : 'cursor-default'
                    }`}
                  >
                    <SenderAvatar
                      address={avatarAddr}
                      name={avatarLabel}
                      sizeClass="w-9.5 h-9.5 mt-0.5"
                      roundedClass="rounded-full"
                    />
                  </button>
                );
              })()}

              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-baseline justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13px] text-[#57554F] dark:text-[#A4A39D] min-w-0">
                    {onViewContactMessages ? (
                      <button
                        type="button"
                        onClick={() => {
                          const contactKey = (
                            activeMail.sender_key ||
                            (isOutboundDetail
                              ? activeMail.to_address
                              : activeMail.from_address) ||
                            ''
                          )
                            .trim()
                            .toLowerCase();
                          if (!contactKey) return;
                          onViewContactMessages({
                            senderKey: contactKey,
                            senderName: routeDisplay.detail.senderPrimary || contactKey,
                            senderAddress:
                              (isOutboundDetail
                                ? activeMail.to_address
                                : activeMail.from_address) || contactKey,
                          });
                        }}
                        title={tr(
                          '点击查看此联系人的全部往来邮件',
                          'Click to view all emails with this contact'
                        )}
                        className="font-semibold text-[#18181B] dark:text-[#F4F3EF] hover:text-tg-accent-ink dark:hover:text-tg-accent-soft hover:underline underline-offset-2 transition-colors cursor-pointer text-left"
                      >
                        <span data-privacy="identity">
                          {routeDisplay.detail.senderPrimary}
                        </span>
                      </button>
                    ) : (
                      <strong
                        data-privacy="identity"
                        className="font-semibold text-[#18181B] dark:text-[#F4F3EF]"
                      >
                        {routeDisplay.detail.senderPrimary}
                      </strong>
                    )}
                    {isFromFeedbackBot && (
                      <span className="px-1.5 py-[0.5px] rounded-[4px] bg-black/[0.06] text-[#484641] dark:bg-white/[0.10] dark:text-[#D4D2CC] text-[9.5px] font-bold tracking-wider uppercase">
                        BOT
                      </span>
                    )}
                    {activeMail.sender_blocked && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-[0.5px] rounded bg-rose-500/12 text-rose-600 dark:text-rose-400 text-[10px] font-semibold">
                        <span>{tr('已屏蔽', 'Blocked')}</span>
                        {onUnblockSender && activeMail.sender_key && (
                          <button
                            type="button"
                            onClick={() => onUnblockSender(activeMail.sender_key!)}
                            className="underline underline-offset-2 hover:text-rose-700 dark:hover:text-rose-300 cursor-pointer"
                          >
                            {tr('解除', 'Unblock')}
                          </button>
                        )}
                      </span>
                    )}
                    {routeDisplay.detail.senderEmail && (
                      <span
                        data-privacy="identity"
                        className="text-xs text-[#8A8780] dark:text-[#7E7C76]"
                      >
                        &lt;{routeDisplay.detail.senderEmail}&gt;
                      </span>
                    )}
                  </div>
                  <span className="text-[11.5px] text-[#8E8B84] dark:text-[#7E7C76] tabular-nums shrink-0">
                    {new Date(activeMail.received_at).toLocaleString(
                      isEn ? 'en-US' : 'zh-CN',
                      { hour12: false }
                    )}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#73716A] dark:text-[#96948E]">
                  <span className="inline-flex flex-wrap items-center gap-1.5 text-[11.5px]">
                    <span>{routeDisplay.detail.recipientLabel}</span>
                    <strong
                      data-privacy="identity"
                      className="font-medium px-1.5 py-0.5 rounded-[5px] text-[#3F3E3A] bg-[#F1F0EC] dark:text-[#D6D4CE] dark:bg-white/[0.07]"
                    >
                      {routeDisplay.detail.recipientPrimary}
                    </strong>
                    {isOutboundDetail && routeDisplay.detail.recipientIsFeedbackBot && (
                      <span className="px-1 py-[0.5px] rounded-[4px] bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[9.5px] font-bold tracking-wider uppercase">
                        BOT
                      </span>
                    )}
                    {routeDisplay.detail.originalToNote && (
                      <span
                        data-privacy="identity"
                        className="inline-flex items-center gap-1 text-slate-500 dark:text-tg-muted"
                      >
                        <span>
                          {tr(
                            `（${routeDisplay.detail.originalToNote}）`,
                            `(${routeDisplay.detail.originalToNote})`
                          )}
                        </span>
                        {!isOutboundDetail && routeDisplay.detail.recipientIsFeedbackBot && (
                          <span className="px-1 py-[0.5px] rounded-[4px] bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[9.5px] font-bold tracking-wider uppercase">
                            BOT
                          </span>
                        )}
                      </span>
                    )}
                    {IS_LITE_EDITION && distinctSubaddress && !isOutboundDetail && (
                      <span className="inline-flex items-center gap-0.5">
                        <button
                          type="button"
                          data-privacy="identity"
                          onClick={handleCopySubaddress}
                          title={tr(
                            `点击复制子地址 ${distinctSubaddress}`,
                            `Click to copy sub-address ${distinctSubaddress}`
                          )}
                          className="inline-flex items-center gap-1 max-w-[240px] px-1.5 py-0.5 rounded-[5px] bg-emerald-500/10 hover:bg-emerald-500/18 border border-emerald-500/20 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300 transition-colors cursor-pointer"
                        >
                          <span className="opacity-70">→</span>
                          <span className="truncate">{distinctSubaddress}</span>
                          {copiedSubaddress ? (
                            <Check className="w-2.5 h-2.5 shrink-0" />
                          ) : (
                            <Copy className="w-2.5 h-2.5 opacity-70 shrink-0" />
                          )}
                        </button>
                        {onFilterByAddress && (
                          <button
                            type="button"
                            onClick={() => onFilterByAddress(distinctSubaddress)}
                            title={tr(
                              '筛选该子地址的邮件',
                              'Filter emails to this sub-address'
                            )}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] text-[10.5px] text-slate-500 dark:text-tg-muted transition-colors cursor-pointer"
                          >
                            <Filter className="w-2.5 h-2.5" />
                            <span>{tr('筛选', 'Filter')}</span>
                          </button>
                        )}
                      </span>
                    )}
                    {routeDisplay.detail.outboundViaAccountNote && (
                      <span
                        data-privacy="identity"
                        className="text-slate-400 dark:text-tg-subtle"
                      >
                        · {routeDisplay.detail.outboundViaAccountNote}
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
                    <span data-privacy="identity">{activeMail.cc_address}</span>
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
                        <span data-privacy="identity">{rtJoined}</span>
                      </div>
                    );
                  })()}
              </div>
            </div>

            {showTranslated && translatedSubject && (
              <div className="flex items-start justify-between gap-2 text-sm text-slate-900 dark:text-tg-text bg-tg-accent/[0.08] dark:bg-tg-accent/[0.16] border border-tg-accent/20 dark:border-tg-accent/35 px-3 py-1.5 rounded-lg">
                <div className="flex items-start gap-2 min-w-0">
                  <Languages className="w-4 h-4 text-tg-accent dark:text-tg-accent-soft shrink-0 mt-0.5" />
                  <span
                    data-privacy="content"
                    className="font-medium break-words"
                  >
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

            {/* 方案 A 精装暖象牙智能条（无验证码/激活链接/图片拦截时自动隐身） */}
            {showSmartStrip && (
              <div className="classic-smart-strip min-h-10 px-3 py-1.5 rounded-[10px] bg-[#F5F2EA] dark:bg-[#252420] border border-[#E7E0D0] dark:border-[#37342B] flex flex-wrap items-center gap-2.5 text-xs">
                {activeMail.otp_code && (
                  <span className="inline-flex items-center gap-2.5 text-[#1C1B19] dark:text-[#F4F2EC]">
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[#66645E] dark:text-[#A4A198] font-medium">
                      <KeyRound className="w-3.5 h-3.5 text-[#7F9465] dark:text-[#9BB37E] shrink-0" />
                      <span>{tr('验证码', 'Code')}</span>
                    </span>
                    <span
                      data-privacy="otp"
                      className={`font-mono text-[15px] tracking-[0.08em] font-bold ${
                        IS_LITE_EDITION && otpFreshness?.fresh === false
                          ? 'text-slate-400 dark:text-slate-500'
                          : ''
                      }`}
                    >
                      {formatOtpDisplayCode(activeMail.otp_code)}
                    </span>
                    {IS_LITE_EDITION && otpFreshness?.fresh ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                        <span>{isEn ? otpFreshness.labelEn : otpFreshness.labelZh}</span>
                      </span>
                    ) : IS_LITE_EDITION && otpFreshness ? (
                      <span className="text-[10px] font-medium text-slate-400 dark:text-slate-500">
                        {isEn ? otpFreshness.labelEn : otpFreshness.labelZh}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={handleCopyCode}
                      title={
                        !IS_LITE_EDITION || otpFreshness?.fresh
                          ? tr('复制验证码', 'Copy code')
                          : tr(
                              '该验证码可能已过期 · 点击仍可复制',
                              'This code may have expired · Click to copy anyway'
                            )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[7px] bg-white hover:bg-[#FCFBF9] dark:bg-[#312F29] dark:hover:bg-[#3A3730] border border-black/[0.09] dark:border-white/[0.12] shadow-[0_1px_1.5px_rgba(24,24,27,0.05)] text-[#272623] dark:text-[#F2F1ED] text-[11px] font-medium transition-colors cursor-pointer"
                    >
                      {copiedOTP ? (
                        <>
                          <Check className="w-3 h-3 text-[#65804B] dark:text-[#9BB37E]" />
                          <span>{tr('已复制', 'Copied')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>{tr('复制', 'Copy')}</span>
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
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[7px] bg-white hover:bg-[#FCFBF9] dark:bg-[#312F29] dark:hover:bg-[#3A3730] border border-black/[0.09] dark:border-white/[0.12] shadow-[0_1px_1.5px_rgba(24,24,27,0.05)] text-[#272623] dark:text-[#F2F1ED] text-[11.5px] font-medium transition-colors max-w-[280px]"
                    >
                      <ExternalLink className="w-3 h-3 text-[#73716A] dark:text-[#A4A198] shrink-0" />
                      <span className="truncate">
                        {formatSmartActionButtonLabel(smartActionLink, isEn)}
                      </span>
                    </a>
                    <button
                      type="button"
                      onClick={async (e) => {
                        const btnEl = e.currentTarget;
                        triggerMicroFeedback(btnEl, 'check');
                        await copyText(smartActionLink.url);
                        setCopiedVerify(true);
                        setTimeout(() => setCopiedVerify(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11.3px] text-[#6A6862] hover:text-[#1C1B19] dark:text-[#A4A198] dark:hover:text-white font-medium cursor-pointer shrink-0 transition-colors"
                    >
                      {copiedVerify ? (
                        <>
                          <Check className="w-3 h-3 text-[#65804B] dark:text-[#9BB37E]" />
                          <span>{tr('已复制', 'Copied')}</span>
                        </>
                      ) : (
                        <span>{tr('复制链接', 'Copy Link')}</span>
                      )}
                    </button>
                  </div>
                )}

                {showRemoteImgHint && (
                  <div className="ml-auto inline-flex items-center gap-1.5 text-[11.3px] text-slate-500 dark:text-tg-muted">
                    <ShieldCheck className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    {IS_LITE_EDITION ? (
                      <span>{tr('已阻断远程图片', 'Remote images blocked')}</span>
                    ) : isCustomProxyAccount ? (
                      remoteImageMode === 'proxy' ? (
                        <>
                          <span>
                            {tr(
                              mediaStats.externalLoaded > 0
                                ? `已通过该账号独立代理加载 ${mediaStats.externalLoaded} 张外部图片（零本机直连）`
                                : '已通过该账号独立代理加载外部图片（零本机直连）',
                              mediaStats.externalLoaded > 0
                                ? `Loaded ${mediaStats.externalLoaded} external images via account proxy (no direct connection)`
                                : 'Loaded external images via account proxy (no direct connection)' 
                            )}
                          </span>
                          <button
                            type="button"
                            onClick={() => setRemoteImageMode('strict')}
                            className="text-slate-700 hover:text-tg-accent-ink dark:text-tg-text dark:hover:text-tg-accent-soft font-semibold underline underline-offset-2 cursor-pointer"
                          >
                            {tr('重新屏蔽', 'Block again')}
                          </button>
                        </>
                      ) : (
                        <>
                          <span>
                            {tr(
                              '零外联 · 独立代理邮箱已默认拦截外部图片防暴露本机 IP',
                              'Zero outbound · Independent proxy mailbox blocks external images by default to protect local IP'
                            )}
                          </span>
                          <button
                            type="button"
                            onClick={() => setRemoteImageMode('proxy')}
                            className="text-slate-700 hover:text-tg-accent-ink dark:text-tg-text dark:hover:text-tg-accent-soft font-semibold underline underline-offset-2 cursor-pointer"
                          >
                            {tr('经账号代理加载图片', 'Load via account proxy')}
                          </button>
                        </>
                      )
                    ) : mediaStats.externalLoaded > 0 ? (
                      <>
                        <span>
                          {mediaStats.externalLoaded > 0
                            ? tr(
                                `已加载 ${mediaStats.externalLoaded} 张外部图片`,
                                `Loaded ${mediaStats.externalLoaded} external images`
                              )
                            : tr('外部图片已加载', 'External images loaded')}
                          {mediaStats.trackersBlocked > 0
                            ? tr(
                                ` · 已拦截 ${mediaStats.trackersBlocked} 个追踪像素`,
                                ` · blocked ${mediaStats.trackersBlocked} trackers`
                              )
                            : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() => setRemoteImageMode('strict')}
                          className="text-slate-700 hover:text-tg-accent-ink dark:text-tg-text dark:hover:text-tg-accent-soft font-semibold underline underline-offset-2 cursor-pointer"
                        >
                          {tr('屏蔽本封图片', 'Block images')}
                        </button>
                      </>
                    ) : remoteImageMode === 'strict' || mediaStatsReported ? (
                      <>
                        <span>
                          {tr('零外联 · 已屏蔽外部图片', 'Zero outbound · External images blocked')}
                        </span>
                        <button
                          type="button"
                          onClick={() => setRemoteImageMode('always')}
                          className="text-slate-700 hover:text-tg-accent-ink dark:text-tg-text dark:hover:text-tg-accent-soft font-semibold underline underline-offset-2 cursor-pointer"
                        >
                          {tr('显示本封图片', 'Show images in this mail')}
                        </button>
                      </>
                    ) : (
                      <>
                        <span>{tr('已允许加载外部图片', 'External images allowed')}</span>
                        <button
                          type="button"
                          onClick={() => setRemoteImageMode('strict')}
                          className="text-slate-700 hover:text-tg-accent-ink dark:text-tg-text dark:hover:text-tg-accent-soft font-semibold underline underline-offset-2 cursor-pointer"
                        >
                          {tr('屏蔽本封图片', 'Block images')}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* zcode 风格统一附件托盘（图片与视频呈现为紧凑净白/深灰圆角画框，PDF 与文件呈现为同源微卡） */}
            {detail && downloadableAttachments.length > 0 && (
              <MessageAttachmentTray
                messageId={detail.id}
                attachments={downloadableAttachments}
                variant="detail"
                className="pt-0.5"
                onPreviewAttachment={(att) =>
                  setPreviewTarget({
                    messageId: detail.id,
                    attachment: att,
                    attachments: downloadableAttachments,
                  })
                }
              />
            )}
          </div>
        );
      })()}

      {/* 正文顶部行动状态横幅：稍后处理 / 关联待办 / 关联日程与会议 */}
      {!IS_LITE_EDITION && (
        <MessageActionBanner
          messageId={activeMail?.id ?? null}
          snoozedUntil={(activeMail as MessageSummary | null)?.snoozed_until}
          snoozeNote={(activeMail as MessageSummary | null)?.snooze_note}
          refreshTick={actionRefreshTick}
          onOpenSnooze={onOpenSnooze}
          onClearSnooze={onClearSnooze}
        />
      )}

      {/* 悬浮精装信纸 / 经典三岛正文区 */}
      <div
        ref={stageRef}
        className={`classic-detail-surface flex-1 min-h-0 overflow-hidden flex flex-col ${
          isTriIslands ? 'bg-white dark:bg-tg-canvas' : 'bg-white dark:bg-[#1F1F23]'
        } desktop-no-drag`}
      >
        {(() => {
          if (!detail) {
            return (
              <div
                className={`classic-detail-surface w-full flex-1 min-h-0 ${
                  isTriIslands
                    ? 'bg-white dark:bg-tg-canvas'
                    : 'bg-white dark:bg-[#1F1F23]'
                } px-5 md:px-7 py-5 flex items-center justify-center text-xs text-[#8E8B84] dark:text-[#7E7C76]`}
              >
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
                  }-${effectiveRemoteImageMode}-${hostApp ? 'host1' : 'host0'}`}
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
              className={`classic-detail-surface w-full flex-1 min-h-0 ${
                isTriIslands
                  ? 'bg-white dark:bg-tg-canvas'
                  : 'bg-white dark:bg-[#1F1F23]'
              } px-5 md:px-7 py-5 overflow-y-auto desktop-no-drag`}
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
                      allowRemoteImages={effectiveAllowRemoteImages}
                      remoteImageMode={effectiveRemoteImageMode}
                      onRemoteMediaStats={IS_LITE_EDITION ? undefined : handleRemoteMediaStats}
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
                    allowRemoteImages={effectiveAllowRemoteImages}
                    remoteImageMode={effectiveRemoteImageMode}
                    onRemoteMediaStats={IS_LITE_EDITION ? undefined : handleRemoteMediaStats}
                    collapsible={false}
                  />
                )
              ) : (
                <pre
                  data-privacy="content"
                  className="whitespace-pre-wrap break-words font-sans text-sm text-[#1d1d1f] dark:text-tg-text leading-relaxed"
                >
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
});
