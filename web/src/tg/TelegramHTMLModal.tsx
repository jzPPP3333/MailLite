import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Languages,
  Loader2,
  RefreshCw,
  Sun,
  Moon,
  Copy,
  Check,
  Download,
  Paperclip,
  KeyRound,
  Image as ImageIcon,
  ShieldCheck,
  Link2,
  ExternalLink,
  Eye,
  Film,
} from 'lucide-react';
import {
  api,
  copyText,
  type Account,
  type ChatBubbleMessage,
  type MessageSummary,
} from '../api/client';
import {
  AttachmentPreviewModal,
  getAttachmentPreviewKind,
  type PreviewAttachmentTarget,
} from '../components/AttachmentPreviewModal';
import { IS_LITE_EDITION } from '../edition';
import { MailSandboxFrame } from '../components/MailSandboxFrame';
import {
  useAnimeSlidingPill,
  useModalPresence,
  useRetainedValue,
} from '../hooks/useAnimeMotion';
import { buildMailSandboxUrl } from '../hooks/useMailSandboxUrl';
import { useI18n } from '../i18n';
import {
  handleAttachmentLinkClick,
  handleRawMessageExportClick,
  useIsHostApp,
} from '../platform/bridge';
import {
  resolveInitialMailRemoteMode,
  useMailDisplayPrefs,
} from '../mailPrefs';
import type { ResolvedTheme } from '../theme';
import {
  formatSmartActionButtonLabel,
  resolveSmartMailActionLink,
} from '../utils/mailActionLink';
import {
  detectMailTargetLang,
  isStaleSameLangTranslation,
} from '../utils/mailLanguage';
import { resolveOneClickUnsubscribeEndpoint } from '../utils/mailUnsubscribe';
import { resolveMailRouteDisplay } from '../utils/mailRouteDisplay';
import { formatTGBytes } from './tgUtils';

export type TelegramHTMLModalMessage = MessageSummary &
  Partial<Omit<ChatBubbleMessage, keyof MessageSummary>>;

export interface TelegramHTMLModalProps {
  message: TelegramHTMLModalMessage | null;
  accounts?: Account[];
  resolvedTheme: ResolvedTheme;
  onClose: () => void;
  onTranslationCached?: (
    msgId: number,
    subject: string,
    body: string,
    hasHTML: boolean,
    translatedHTML?: string
  ) => void;
}

const HTMLTranslateModeTabs: React.FC<{
  mode: 'orig' | 'zh' | 'bilingual';
  translating: boolean;
  targetTranslateLang: string;
  isEn: boolean;
  tr: (zh: string, en: string) => string;
  onSelectOrig: () => void;
  onSelectTranslated: (target: 'zh' | 'bilingual') => void;
}> = ({
  mode,
  translating,
  targetTranslateLang,
  isEn,
  tr,
  onSelectOrig,
  onSelectTranslated,
}) => {
  const { containerRef, pillRef } = useAnimeSlidingPill(
    mode,
    `${isEn}-${targetTranslateLang}`
  );

  return (
    <div
      ref={containerRef}
      className="relative flex items-center bg-slate-100 dark:bg-tg-canvas p-0.5 rounded-lg text-xs"
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        className={`anime-sliding-pill rounded-md shadow-2xs ${
          mode === 'orig'
            ? 'bg-white dark:bg-tg-selected'
            : 'bg-tg-accent'
        }`}
      />
      <button
        type="button"
        data-pill-key="orig"
        onClick={onSelectOrig}
        className={`relative z-10 px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
          mode === 'orig'
            ? 'text-slate-900 dark:text-white'
            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
        }`}
      >
        {tr('原文', 'Original')}
      </button>
      <button
        type="button"
        data-pill-key="zh"
        disabled={translating}
        onClick={() => onSelectTranslated('zh')}
        className={`relative z-10 inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
          mode === 'zh'
            ? 'text-white'
            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
        }`}
      >
        {translating && mode !== 'bilingual' ? (
          <Loader2 className="w-3 h-3 animate-spin" />
        ) : (
          <Languages className="w-3 h-3" />
        )}
        <span>
          {targetTranslateLang === 'en'
            ? tr('英文', 'English')
            : tr('中文', 'Chinese')}
        </span>
      </button>
      <button
        type="button"
        data-pill-key="bilingual"
        disabled={translating}
        onClick={() => onSelectTranslated('bilingual')}
        className={`relative z-10 px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
          mode === 'bilingual'
            ? 'text-white'
            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
        }`}
      >
        {tr('双语', 'Bilingual')}
      </button>
    </div>
  );
};

export const TelegramHTMLModal: React.FC<TelegramHTMLModalProps> = ({
  message,
  accounts,
  resolvedTheme,
  onClose,
  onTranslationCached,
}) => {
  const { isEn, tr } = useI18n();
  const hostApp = useIsHostApp();
  const retainedMsg = useRetainedValue(message);
  const { mounted, backdropRef, panelRef } = useModalPresence(Boolean(message));
  const { remoteImagePolicy } = useMailDisplayPrefs();
  const targetAccId = retainedMsg?.account_id ?? message?.account_id;
  const accountProxyMode =
    retainedMsg?.account_proxy_mode ||
    message?.account_proxy_mode ||
    accounts?.find((a) => a.id === targetAccId)?.proxy_mode ||
    '';
  const isCustomProxyAccount =
    accountProxyMode.trim().toLowerCase() === 'custom';
  const [mode, setMode] = useState<'orig' | 'zh' | 'bilingual'>('orig');
  const [translating, setTranslating] = useState(false);
  const [transRev, setTransRev] = useState(0);
  const [translateErr, setTranslateErr] = useState('');
  const [translatedSubject, setTranslatedSubject] = useState('');
  const [hasTranslatedHTML, setHasTranslatedHTML] = useState(false);
  const [mailDarkOverride, setMailDarkOverride] = useState<boolean | null>(null);
  const [trackedResolvedTheme, setTrackedResolvedTheme] =
    useState<ResolvedTheme>(resolvedTheme);

  if (resolvedTheme !== trackedResolvedTheme) {
    setTrackedResolvedTheme(resolvedTheme);
    setMailDarkOverride(null);
  }
  const [remoteImageMode, setRemoteImageMode] = useState<
    'strict' | 'smart' | 'always' | 'proxy'
  >(() =>
    IS_LITE_EDITION
      ? 'strict'
      : resolveInitialMailRemoteMode(remoteImagePolicy, accountProxyMode)
  );
  const effectiveRemoteImageMode = IS_LITE_EDITION ? 'strict' : remoteImageMode;
  const allowRemoteImages = !IS_LITE_EDITION && effectiveRemoteImageMode !== 'strict';
  const [copiedOTP, setCopiedOTP] = useState(false);
  const [copiedVerify, setCopiedVerify] = useState(false);
  const [unsubscribeBusy, setUnsubscribeBusy] = useState(false);
  const [unsubscribeFeedback, setUnsubscribeFeedback] = useState<{
    tone: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [previewTarget, setPreviewTarget] =
    useState<PreviewAttachmentTarget | null>(null);
  const translateReqSeqRef = useRef(0);

  useEffect(() => {
    translateReqSeqRef.current++;
    setPreviewTarget(null);
    setUnsubscribeBusy(false);
    setUnsubscribeFeedback(null);
    if (!message) return;
    setMode('orig');
    setTranslating(false);
    setTranslateErr('');
    setTranslatedSubject(message.translated_subject || '');
    setHasTranslatedHTML(Boolean(message.has_translated_html));
    setMailDarkOverride(null);
    setRemoteImageMode(
      IS_LITE_EDITION
        ? 'strict'
        : resolveInitialMailRemoteMode(remoteImagePolicy, accountProxyMode)
    );
    setTransRev(0);
    setCopiedOTP(false);
    setCopiedVerify(false);
  }, [message?.id, remoteImagePolicy, accountProxyMode]);

  useEffect(() => {
    if (!message) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [message, onClose]);

  const smartActionLink = useMemo(() => {
    if (!retainedMsg) return null;
    return resolveSmartMailActionLink({
      verifyUrl: retainedMsg.verify_url,
      subject: retainedMsg.subject,
      htmlBody: retainedMsg.html_body,
      textBody: retainedMsg.text_body,
      direction: retainedMsg.direction,
    });
  }, [
    retainedMsg?.id,
    retainedMsg?.verify_url,
    retainedMsg?.subject,
    retainedMsg?.html_body,
    retainedMsg?.text_body,
    retainedMsg?.direction,
  ]);

  if (!mounted || !retainedMsg) return null;

  const effectiveMailDark =
    mailDarkOverride !== null ? mailDarkOverride : resolvedTheme === 'dark';

  const targetTranslateLang = detectMailTargetLang(
    retainedMsg.subject,
    retainedMsg.text_body || '',
    retainedMsg.html_body
  );

  const ensureTranslated = async (
    targetMode: 'zh' | 'bilingual',
    force = false
  ) => {
    if (IS_LITE_EDITION) return;
    const staleSameLang = isStaleSameLangTranslation({
      origSubject: retainedMsg.subject,
      origText: retainedMsg.text_body || '',
      origHTML: retainedMsg.html_body,
      transSubject: translatedSubject || retainedMsg.translated_subject || '',
      transBody: retainedMsg.translated_body || '',
      transHTML: retainedMsg.translated_html,
    });
    const ready =
      !staleSameLang &&
      (retainedMsg.has_html
        ? hasTranslatedHTML
        : Boolean(retainedMsg.translated_body || translatedSubject));

    if (!force && ready) {
      setMode(targetMode);
      return;
    }

    const reqSeq = ++translateReqSeqRef.current;
    const targetMsgId = retainedMsg.id;
    setTranslating(true);
    setTranslateErr('');
    try {
      const res = await api.translateMessage(targetMsgId, force);
      onTranslationCached?.(
        targetMsgId,
        res.translated_subject || '',
        res.translated_body || '',
        Boolean(res.has_translated_html),
        res.translated_html
      );
      if (reqSeq !== translateReqSeqRef.current) return;
      setTranslatedSubject(res.translated_subject || '');
      setHasTranslatedHTML(Boolean(res.has_translated_html));
      setTransRev((r) => r + 1);
      setMode(targetMode);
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

  const handleCopyOTP = async () => {
    if (!retainedMsg.otp_code) return;
    await copyText(retainedMsg.otp_code);
    setCopiedOTP(true);
    setTimeout(() => setCopiedOTP(false), 1800);
  };

  const iframeSrc = (() => {
    const base = buildMailSandboxUrl({
      messageId: retainedMsg.id,
      translatedMode: mode === 'orig' ? 'off' : mode,
      transRev,
      dark: effectiveMailDark,
      allowRemoteImages,
      hostApp,
    });
    if (effectiveRemoteImageMode === 'strict') return base;
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}remote_img=${effectiveRemoteImageMode}`;
  })();

  const nonInlineAttachments = (retainedMsg.attachments || []).filter(
    (att) => !att.is_inline
  );
  const oneClickUnsubscribeEndpoint = resolveOneClickUnsubscribeEndpoint(
    retainedMsg.list_unsubscribe,
    retainedMsg.list_unsubscribe_post
  );

  const isModalOpen = Boolean(message);

  return (
    <div
      ref={backdropRef}
      data-mh-modal-open={isModalOpen ? '1' : undefined}
      role="dialog"
      aria-modal={isModalOpen ? 'true' : undefined}
      style={!isModalOpen ? { pointerEvents: 'none' } : undefined}
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-2 sm:p-5 desktop-no-drag"
    >
      <div
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl h-[90vh] rounded-2xl bg-white dark:bg-tg-panel border border-slate-200 dark:border-tg-elevated shadow-2xl flex flex-col overflow-hidden"
      >
        {/* 弹窗顶栏 */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-tg-border flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {mode !== 'orig' && translatedSubject
                ? translatedSubject
                : retainedMsg.subject || tr('（无主题）', '(No subject)')}
            </div>
            {(() => {
              const routeDisplay = resolveMailRouteDisplay(retainedMsg, tr);
              return (
                <div
                  data-allhub-modal-account={retainedMsg.account_email}
                  title={routeDisplay.modalSubtitle}
                  className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5"
                >
                  {routeDisplay.modalSubtitle}
                </div>
              );
            })()}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* 原文 / 译文 / 双语切换（仅完整版显示） */}
            {!IS_LITE_EDITION && (
              <>
                <HTMLTranslateModeTabs
                  mode={mode}
                  translating={translating}
                  targetTranslateLang={targetTranslateLang}
                  isEn={isEn}
                  tr={tr}
                  onSelectOrig={() => setMode('orig')}
                  onSelectTranslated={(target) =>
                    void ensureTranslated(target, false)
                  }
                />

                {mode !== 'orig' && (
                  <button
                    type="button"
                    disabled={translating}
                    onClick={() => void ensureTranslated(mode, true)}
                    title={tr('强制重新翻译', 'Force re-translate')}
                    className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-tg-hover cursor-pointer mh-pressable"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${translating ? 'animate-spin' : ''}`}
                    />
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              onClick={() => setMailDarkOverride(!effectiveMailDark)}
              title={
                effectiveMailDark
                  ? tr('切换为浅色信纸', 'Switch to light paper')
                  : tr('切换为深色信纸', 'Switch to dark paper')
              }
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-tg-hover cursor-pointer mh-pressable"
            >
              {effectiveMailDark ? (
                <Sun className="w-4 h-4 text-amber-400" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </button>

            {retainedMsg.has_remote_images &&
              (IS_LITE_EDITION ? (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium border bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60">
                  <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
                  <span className="hidden sm:inline">
                    {tr('已阻断远程图片', 'Remote images blocked')}
                  </span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    setRemoteImageMode((m) =>
                      isCustomProxyAccount
                        ? m === 'proxy'
                          ? 'strict'
                          : 'proxy'
                        : m === 'strict'
                        ? 'always'
                        : 'strict'
                    )
                  }
                  title={
                    isCustomProxyAccount
                      ? remoteImageMode === 'proxy'
                        ? tr(
                            '当前已通过该账号独立代理加载图片，点击重新屏蔽',
                            'Images loaded via account proxy; click to block again'
                          )
                        : tr(
                            '零外联：独立代理邮箱默认拦截外部图片，点击经账号代理加载',
                            'Zero outbound: click to load images via account proxy'
                          )
                      : allowRemoteImages
                      ? tr(
                          '当前已加载外部图片，点击可临时屏蔽本封外链图',
                          'Remote images loaded; click to block external images for this email'
                        )
                      : tr(
                          '当前已屏蔽外链图片，点击恢复显示图片',
                          'External images blocked; click to load images'
                        )
                  }
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium border cursor-pointer mh-pressable ${
                    allowRemoteImages
                      ? 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100 dark:bg-tg-canvas dark:text-slate-300 dark:border-tg-elevated'
                      : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60'
                  }`}
                >
                  {allowRemoteImages ? (
                    <ImageIcon className="w-3.5 h-3.5 text-tg-accent" />
                  ) : (
                    <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
                  )}
                  <span className="hidden sm:inline">
                    {isCustomProxyAccount
                      ? remoteImageMode === 'proxy'
                        ? tr('重新屏蔽', 'Block Again')
                        : tr('经代理加载', 'Load via Proxy')
                      : allowRemoteImages
                      ? tr('屏蔽外链图', 'Block Images')
                      : tr('显示图片', 'Load Images')}
                  </span>
                </button>
              ))}

            {!IS_LITE_EDITION &&
              oneClickUnsubscribeEndpoint &&
              (retainedMsg.dkim_status === 'pass' ? (
                <button
                  type="button"
                  disabled={unsubscribeBusy}
                  onClick={async () => {
                    if (unsubscribeBusy) return;
                    setUnsubscribeBusy(true);
                    setUnsubscribeFeedback(null);
                    try {
                      await api.unsubscribeMessage(retainedMsg.id, false);
                      setUnsubscribeFeedback({
                        tone: 'ok',
                        text: tr(
                          '已提交一键退订请求',
                          'One-click unsubscribe request sent'
                        ),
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
                  title={tr('RFC 8058 一键退订', 'RFC 8058 One-click unsubscribe')}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium border border-rose-200 dark:border-rose-500/35 bg-rose-50 hover:bg-rose-100 dark:bg-rose-500/15 dark:hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed mh-pressable"
                >
                  {unsubscribeBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ExternalLink className="w-3.5 h-3.5" />
                  )}
                  <span className="hidden sm:inline">
                    {unsubscribeBusy
                      ? tr('正在退订…', 'Unsubscribing…')
                      : tr('一键退订', 'Unsubscribe')}
                  </span>
                </button>
              ) : (
                <span
                  title={tr(
                    '该邮件 DKIM 未通过可信验证，已禁用一键退订',
                    'DKIM verification not trusted — one-click unsubscribe disabled'
                  )}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border border-amber-200 dark:border-amber-800/60 bg-amber-50/85 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 cursor-not-allowed select-none"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  <span className="hidden sm:inline">
                    {tr('DKIM 未验证·禁退订', 'DKIM unverified')}
                  </span>
                </span>
              ))}

            <a
              href={api.getRawMessageUrl(retainedMsg.id)}
              download
              onClick={(e) =>
                handleRawMessageExportClick(
                  e,
                  retainedMsg.id,
                  `maillite-${retainedMsg.id}.eml`
                )
              }
              title={tr('导出原信 (.eml)', 'Export Original (.eml)')}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-tg-hover mh-pressable"
            >
              <Download className="w-4 h-4" />
            </a>

            <button
              type="button"
              onClick={onClose}
              title={tr('关闭 (Esc)', 'Close (Esc)')}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-tg-hover cursor-pointer mh-pressable"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {translateErr && (
          <div className="px-4 py-2 bg-rose-50 dark:bg-rose-950/50 text-xs text-rose-600 dark:text-rose-300 border-b border-rose-200 dark:border-rose-800/60">
            {translateErr}
          </div>
        )}

        {!IS_LITE_EDITION && unsubscribeFeedback && (
          <div
            className={`px-4 py-2 text-xs border-b ${
              unsubscribeFeedback.tone === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                : 'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
            }`}
          >
            {unsubscribeFeedback.text}
          </div>
        )}

        {/* 验证码、操作链接与附件快捷条 */}
        {(retainedMsg.otp_code ||
          Boolean(smartActionLink) ||
          nonInlineAttachments.length > 0) && (
          <div className="px-4 py-2 bg-slate-50 dark:bg-tg-canvas-deep border-b border-slate-200 dark:border-tg-border flex flex-wrap items-center justify-between gap-2 shrink-0">
            {retainedMsg.otp_code && (
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  <KeyRound className="w-3.5 h-3.5" />
                  {tr('验证码:', 'OTP:')}
                  <strong className="font-mono text-sm tracking-wider text-emerald-900 dark:text-emerald-100">
                    {retainedMsg.otp_code}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={handleCopyOTP}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer mh-pressable"
                >
                  {copiedOTP ? (
                    <>
                      <Check className="w-3 h-3" />
                      <span>{tr('已复制', 'Copied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>{tr('复制', 'Copy')}</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {smartActionLink && (
              <div className="flex items-center gap-1.5 min-w-0">
                <a
                  href={smartActionLink.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={smartActionLink.url}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-tg-accent hover:bg-tg-accent-hover text-white text-xs font-medium max-w-[280px] mh-pressable"
                >
                  <Link2 className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    {smartActionLink.isVerify
                      ? tr('打开确认链接', 'Open Verification Link')
                      : formatSmartActionButtonLabel(smartActionLink, isEn)}
                  </span>
                  <ExternalLink className="w-3 h-3 opacity-85 shrink-0" />
                </a>
                <button
                  type="button"
                  onClick={async () => {
                    await copyText(smartActionLink.url);
                    setCopiedVerify(true);
                    setTimeout(() => setCopiedVerify(false), 1800);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white dark:bg-tg-panel-alt border border-slate-200 dark:border-tg-border-strong text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer shrink-0 mh-pressable"
                >
                  {copiedVerify ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-500" />
                      <span>{tr('已复制链接', 'Link Copied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>{tr('复制链接', 'Copy Link')}</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {nonInlineAttachments.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {nonInlineAttachments.map((att) => {
                  const previewKind = getAttachmentPreviewKind(att);
                  const downloadUrl = api.getAttachmentUrl(
                    retainedMsg.id,
                    att.id,
                    false
                  );
                  return (
                    <div
                      key={att.id}
                      className="inline-flex items-center rounded-md bg-white dark:bg-tg-panel-alt border border-slate-200 dark:border-tg-border-strong text-xs text-slate-700 dark:text-slate-200 hover:border-tg-accent overflow-hidden"
                    >
                      <a
                        href={downloadUrl}
                        download={previewKind ? undefined : att.filename}
                        onClick={(e) => {
                          if (previewKind) {
                            e.preventDefault();
                            setPreviewTarget({
                              messageId: retainedMsg.id,
                              attachment: att,
                              attachments: nonInlineAttachments,
                            });
                            return;
                          }
                          handleAttachmentLinkClick(
                            e,
                            retainedMsg.id,
                            att.id,
                            att.filename
                          );
                        }}
                        title={
                          previewKind === 'video'
                            ? tr('点击播放视频', 'Click to play video')
                            : previewKind
                            ? tr('点击预览附件', 'Click to preview')
                            : tr('点击下载附件', 'Click to download')
                        }
                        className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 cursor-pointer"
                      >
                        {previewKind === 'video' ? (
                          <Film className="w-3 h-3 text-tg-accent" />
                        ) : previewKind ? (
                          <Eye className="w-3 h-3 text-tg-accent" />
                        ) : (
                          <Paperclip className="w-3 h-3 text-tg-accent" />
                        )}
                        <span className="max-w-[160px] truncate">{att.filename}</span>
                        <span className="text-[10px] text-slate-400">
                          ({formatTGBytes(att.size)})
                        </span>
                      </a>
                      <a
                        href={downloadUrl}
                        download={att.filename}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleAttachmentLinkClick(
                            e,
                            retainedMsg.id,
                            att.id,
                            att.filename
                          );
                        }}
                        title={tr('下载原文件', 'Download')}
                        className="px-2 py-1 border-l border-slate-200/80 dark:border-tg-border text-tg-accent hover:bg-slate-50 dark:hover:bg-tg-hover"
                      >
                        <Download className="w-3 h-3" />
                      </a>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {IS_LITE_EDITION && retainedMsg.has_remote_images && (
          <div className="flex items-center gap-1.5 px-4 py-1.5 text-xs text-slate-600 dark:text-tg-muted">
            <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
            {tr('已阻断远程图片', 'Remote images blocked')}
          </div>
        )}

        {/* 安全隔离双缓冲沙箱 iframe */}
        <div className="flex-1 min-h-0 p-2 sm:p-3 bg-slate-100 dark:bg-tg-canvas overflow-hidden flex flex-col desktop-no-drag">
          <MailSandboxFrame
            frameKey={`${retainedMsg.id}-${mode}-${transRev}-${
              effectiveMailDark ? 'dark' : 'light'
            }-${effectiveRemoteImageMode}-${hostApp ? 'host1' : 'host0'}`}
            contentIdentity={String(retainedMsg.id)}
            title={`tg-html-${retainedMsg.id}`}
            src={iframeSrc}
            dark={effectiveMailDark}
            lightSurfaceClassName="bg-white border-slate-200 dark:border-white/[0.12]"
            darkSurfaceClassName="bg-tg-canvas border-tg-border"
          />
        </div>
      </div>

      <AttachmentPreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
      />
    </div>
  );
};
