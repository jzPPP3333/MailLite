import React, { useEffect, useMemo, useState } from 'react';
import {
  Check, Copy, Download, ExternalLink, Eye, FileText, Image as ImageIcon, KeyRound, Languages, Link2,
  Loader2, Mail, MailOpen, Reply, Star, Trash2,
} from 'lucide-react';
import { api, type Attachment, type ChatBubbleMessage } from '../../api/client';
import {
  getAttachmentPreviewKind,
  partitionMessageAttachments,
} from '../../components/AttachmentPreviewModal';
import { getProviderDotColor } from '../../components/ProviderBadge';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import { handleAttachmentLinkClick } from '../../platform/bridge';
import type { DefaultMailBodyMode } from '../../mailPrefs';
import type { ResolvedTheme } from '../../theme';
import {
  formatSmartActionButtonLabel,
  resolveSmartMailActionLink,
  type SmartMailActionLink,
} from '../../utils/mailActionLink';
import { detectMailTargetLang } from '../../utils/mailLanguage';
import { NativeRichMailBody } from '../NativeRichMailBody';
import {
  estimateBubbleVisualLength, extractDistinctToAddress, formatTGBytes,
  getAttachmentKindBadge, normalizeBubbleText, renderLinkedText,
} from '../tgUtils';

const COLLAPSE_CHAR_LIMIT = 900;
const COLLAPSE_CHAR_TRIGGER = 1150;
const COLLAPSE_LINE_LIMIT = 18;
const COLLAPSE_LINE_TRIGGER = 24;
const BUBBLE_RICH_COLLAPSE_MAX_PX = 480;
const BUBBLE_RICH_COLLAPSE_TRIGGER_PX = 620;
const CARD_RICH_COLLAPSE_MAX_PX = 580;
const CARD_RICH_COLLAPSE_TRIGGER_PX = 740;

export interface ResolvedMessageBodyState {
  effectiveBodyMode: DefaultMailBodyMode;
  isOriginalMode: boolean;
  activeRichHTML: string;
  showNativeRich: boolean;
  rawBody: string;
  isLongText: boolean;
  displayedText: string;
  hasRichExtras: boolean;
  smartActionLink?: SmartMailActionLink | null;
}

export function resolveMessageBodyState(params: {
  msg: ChatBubbleMessage;
  defaultBodyMode: DefaultMailBodyMode;
  overrideMode?: DefaultMailBodyMode;
  isTranslatedOpen: boolean;
  expanded: boolean;
  fullText?: string;
  fullHTML?: string;
  fullTransHTML?: string;
}): ResolvedMessageBodyState {
  const { msg, defaultBodyMode, overrideMode, isTranslatedOpen, expanded, fullText, fullHTML, fullTransHTML } = params;

  const resolvedPlainText = fullText !== undefined ? fullText : msg.text_body;
  const rawBody = normalizeBubbleText(
    isTranslatedOpen && msg.translated_body ? msg.translated_body : resolvedPlainText,
    msg.snippet
  );
  const lineCount = rawBody ? rawBody.split('\n').length : 0;
  const effectiveBodyMode: DefaultMailBodyMode = overrideMode || defaultBodyMode;
  const isOriginalMode = effectiveBodyMode === 'original';

  const resolvedRichHTML = fullHTML !== undefined ? fullHTML : msg.html_body || '';
  const resolvedTransHTML = fullTransHTML !== undefined ? fullTransHTML : msg.translated_html || '';
  const activeRichHTML = isTranslatedOpen
    ? resolvedTransHTML || (!msg.translated_body ? resolvedRichHTML : '')
    : resolvedRichHTML;

  const showNativeRich = Boolean(msg.has_html && effectiveBodyMode !== 'plain' && activeRichHTML);

  const visualCharLen = estimateBubbleVisualLength(rawBody);
  const isLongText = Boolean(
    visualCharLen > COLLAPSE_CHAR_TRIGGER ||
      lineCount > COLLAPSE_LINE_TRIGGER ||
      msg.text_truncated ||
      (msg.html_truncated && effectiveBodyMode !== 'plain' && !activeRichHTML)
  );

  const displayedText =
    isLongText && !expanded
      ? rawBody.split('\n').slice(0, COLLAPSE_LINE_LIMIT).join('\n').slice(0, COLLAPSE_CHAR_LIMIT).trimEnd()
      : rawBody;

  const smartActionLink = resolveSmartMailActionLink({
    verifyUrl: msg.verify_url,
    subject: msg.subject,
    htmlBody: msg.html_body,
    textBody: msg.text_body,
    direction: msg.direction,
  });

  const hasRichExtras = Boolean(
    msg.otp_code || smartActionLink || msg.attachments.length > 0
  );

  return {
    effectiveBodyMode,
    isOriginalMode,
    activeRichHTML,
    showNativeRich,
    rawBody,
    isLongText,
    displayedText,
    hasRichExtras,
    smartActionLink,
  };
}

export const TelegramMessageActions: React.FC<{
  msg: ChatBubbleMessage;
  isOutbound: boolean;
  isTranslatedOpen: boolean;
  isTranslating: boolean;
  onQuoteReply: () => void;
  onToggleTranslate: () => void;
  onOpenHTMLModal: () => void;
  onToggleStar: () => void;
  onToggleRead: () => void;
  onDelete: () => void;
}> = ({
  msg, isOutbound, isTranslatedOpen, isTranslating, onQuoteReply,
  onToggleTranslate, onOpenHTMLModal, onToggleStar, onToggleRead, onDelete,
}) => {
  const { tr } = useI18n();
  const btnCls =
    'p-1.5 rounded-full text-slate-500 hover:text-tg-accent-ink hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover transition-colors cursor-pointer';

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="inline-flex items-center gap-0.5 p-0.5 rounded-full tg-mac-menu"
    >
      {!IS_LITE_EDITION && !isOutbound && (
        <button type="button" onClick={onQuoteReply} title={tr('引用回复此邮件', 'Reply to this email')} className={btnCls}>
          <Reply className="w-3.5 h-3.5" />
        </button>
      )}

      {!IS_LITE_EDITION && (
        <button
          type="button"
          disabled={isTranslating}
          onClick={onToggleTranslate}
          title={
            isTranslatedOpen
              ? tr('切回原文', 'Show original')
              : detectMailTargetLang(msg.subject, msg.text_body, msg.html_body) === 'en'
              ? tr('原位译为英文', 'Translate to English')
              : tr('原位译为中文', 'Translate to Chinese')
          }
          className={`p-1.5 rounded-full transition-colors cursor-pointer ${
            isTranslatedOpen
              ? 'bg-tg-accent text-white'
              : 'text-slate-500 hover:text-tg-accent-ink hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover'
          }`}
        >
          {isTranslating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Languages className="w-3.5 h-3.5" />}
        </button>
      )}

      <button
        type="button"
        onClick={onOpenHTMLModal}
        title={msg.has_html ? tr('打开原信富文本排版', 'Open original HTML view') : tr('查看邮件详情', 'View email details')}
        className={btnCls}
      >
        {msg.has_html ? <ExternalLink className="w-3.5 h-3.5" /> : <FileText className="w-3.5 h-3.5" />}
      </button>

      <button
        type="button"
        onClick={onToggleStar}
        title={msg.is_starred ? tr('取消星标', 'Unstar') : tr('加星标', 'Star')}
        className="p-1.5 rounded-full text-slate-500 hover:text-amber-500 hover:bg-slate-100 dark:text-tg-muted dark:hover:bg-tg-hover transition-colors cursor-pointer"
      >
        <Star className={`w-3.5 h-3.5 ${msg.is_starred ? 'fill-amber-400 text-amber-400' : ''}`} />
      </button>

      {!isOutbound && (
        <button
          type="button"
          onClick={onToggleRead}
          title={msg.is_read ? tr('标为未读', 'Mark as unread') : tr('标为已读', 'Mark as read')}
          className={btnCls}
        >
          {msg.is_read ? <Mail className="w-3.5 h-3.5" /> : <MailOpen className="w-3.5 h-3.5 text-tg-accent" />}
        </button>
      )}

      <button
        type="button"
        onClick={onDelete}
        title={tr('删除此消息', 'Delete message')}
        className="p-1.5 rounded-full text-slate-500 hover:text-rose-500 hover:bg-rose-50 dark:text-tg-muted dark:hover:text-rose-300 dark:hover:bg-rose-950/30 transition-colors cursor-pointer"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};

export const TelegramMessageAccountBadge: React.FC<{
  msg: ChatBubbleMessage;
  copied: boolean;
  onCopy: () => void;
}> = ({ msg, copied, onCopy }) => {
  const { tr } = useI18n();
  const subTo = extractDistinctToAddress(msg.account_email, msg.to_address);
  const routeLabel = subTo ? `${msg.account_email} → ${subTo}` : msg.account_email;

  return (
    <div className="inline-flex items-center gap-1 shrink-0">
      {msg.mailbox && msg.mailbox.toUpperCase() !== 'INBOX' && (
        <span
          title={tr(`垃圾箱巡检发现 (${msg.mailbox})`, `Found in spam/junk folder (${msg.mailbox})`)}
          className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-medium"
        >
          {tr('垃圾箱', 'Spam')}
        </span>
      )}
      <button
        type="button"
        data-allhub-bubble-account={msg.account_email}
        onClick={onCopy}
        title={tr(`收件邮箱: ${routeLabel}（点击复制）`, `Recipient mailbox: ${routeLabel} (Click to copy)`)}
        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] leading-[1.35] font-medium min-w-0 max-w-[185px] transition-colors cursor-pointer ${
          copied
            ? 'bg-emerald-600 text-white'
            : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-tg-elevated dark:hover:bg-tg-hover text-slate-600 dark:text-tg-muted'
        }`}
      >
        {copied ? (
          <>
            <Check className="w-2.5 h-2.5 shrink-0" />
            <span className="truncate leading-[1.35]">{msg.account_email}</span>
          </>
        ) : (
          <>
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${getProviderDotColor(msg.account_provider)}`} />
            <span className="truncate leading-[1.35]">{msg.account_name || msg.account_email.split('@')[0]}</span>
          </>
        )}
      </button>
    </div>
  );
};

export const TelegramBodyModeSwitcher: React.FC<{
  variant: 'card' | 'bubble';
  effectiveBodyMode: DefaultMailBodyMode;
  onChangeMode: (mode: DefaultMailBodyMode) => void;
  onOpenHTMLModal: () => void;
}> = ({ variant, effectiveBodyMode, onChangeMode, onOpenHTMLModal }) => {
  const { tr } = useI18n();

  if (variant === 'card') {
    const cardOptions: Array<{ key: DefaultMailBodyMode; label: string }> = [
      { key: 'original', label: tr('原信排版', 'Original') },
      { key: 'rich', label: tr('富文本', 'Rich') },
      { key: 'plain', label: tr('纯文本', 'Plain') },
    ];
    return (
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center p-0.5 rounded-full bg-slate-100 dark:bg-tg-elevated text-[11px]">
          {cardOptions.map((opt) => {
            const active = effectiveBodyMode === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => onChangeMode(opt.key)}
                className={`px-2 py-0.5 rounded-full font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-tg-hover text-tg-accent-ink dark:text-white shadow-2xs'
                    : 'text-slate-500 dark:text-tg-muted hover:text-slate-800 dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onOpenHTMLModal}
          className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-tg-accent-ink dark:text-tg-muted dark:hover:text-tg-accent-bright cursor-pointer"
        >
          <span>{tr('全屏窗口', 'Full modal')}</span>
          <ExternalLink className="w-3 h-3" />
        </button>
      </div>
    );
  }

  const bubbleOptions: Array<{ key: DefaultMailBodyMode; label: string }> = [
    { key: 'original', label: tr('原信排版', 'Orig') },
    { key: 'rich', label: tr('富文本', 'Rich') },
    { key: 'plain', label: tr('纯文本', 'Plain') },
  ];

  return (
    <>
      {bubbleOptions.map((opt) => {
        const active = effectiveBodyMode === opt.key;
        return (
          <button
            key={opt.key}
            type="button"
            onClick={() => onChangeMode(opt.key)}
            className={`text-[11px] leading-[1.35] transition-colors cursor-pointer ${
              active
                ? 'font-semibold text-tg-accent-ink dark:text-tg-accent-bright'
                : 'font-medium text-slate-400 hover:text-tg-accent-ink dark:text-tg-subtle dark:hover:text-tg-accent-bright hover:underline'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
      <button
        type="button"
        onClick={onOpenHTMLModal}
        title={tr('在独立大窗口中打开原信排版', 'Open in full modal window')}
        className="inline-flex items-center gap-0.5 text-[11px] font-medium text-slate-400 hover:text-tg-accent-ink dark:text-tg-subtle dark:hover:text-tg-accent-bright cursor-pointer"
      >
        <ExternalLink className="w-2.5 h-2.5" />
      </button>
    </>
  );
};

interface TelegramMessageBodyProps {
  variant: 'card' | 'bubble';
  isOutbound?: boolean;
  msg: ChatBubbleMessage;
  bodyState: ResolvedMessageBodyState;
  expanded: boolean;
  hasCachedFullHTML: boolean;
  loadingFullContent: boolean;
  resolvedTheme: ResolvedTheme;
  allowRemoteImages: boolean;
  transErr?: string;
  copiedId: string | number | null;
  hideInlineOTPActions?: boolean;
  onToggleExpand: () => void;
  onContentResize: () => void;
  onCopyTextWithKey: (val: string, key: string | number) => void;
  onChangeModeOverride: (mode: DefaultMailBodyMode) => void;
  onOpenHTMLModal: () => void;
  onPreviewAttachment?: (att: Attachment) => void;
}

export const TelegramMessageBody: React.FC<TelegramMessageBodyProps> = ({
  variant, isOutbound = false, msg, bodyState, expanded, hasCachedFullHTML, loadingFullContent,
  resolvedTheme, allowRemoteImages, transErr, copiedId, hideInlineOTPActions = false, onToggleExpand,
  onContentResize, onCopyTextWithKey, onChangeModeOverride, onOpenHTMLModal,
  onPreviewAttachment,
}) => {
  const { isEn, tr } = useI18n();
  const {
    effectiveBodyMode,
    isOriginalMode,
    activeRichHTML,
    showNativeRich,
    isLongText,
    displayedText,
    smartActionLink: stateActionLink,
  } = bodyState;
  const smartActionLink = useMemo(
    () =>
      stateActionLink !== undefined
        ? stateActionLink
        : resolveSmartMailActionLink({
            verifyUrl: msg.verify_url,
            subject: msg.subject,
            htmlBody: msg.html_body,
            textBody: msg.text_body,
            direction: msg.direction,
          }),
    [
      stateActionLink,
      msg.verify_url,
      msg.subject,
      msg.html_body,
      msg.text_body,
      msg.direction,
    ]
  );
  const isCard = variant === 'card';
  const isCopiedOTP = copiedId === msg.id;
  const isCopiedVerify = copiedId === `verify:${msg.id}`;
  const [failedImageIds, setFailedImageIds] = useState<Record<number, boolean>>({});
  const [loadedImageIds, setLoadedImageIds] = useState<Record<number, boolean>>({});

  useEffect(() => {
    setFailedImageIds({});
    setLoadedImageIds({});
  }, [msg.id]);

  const { inlineImages, fileAttachments } = useMemo(
    () => partitionMessageAttachments(msg.attachments, failedImageIds),
    [msg.attachments, failedImageIds]
  );

  return (
    <>
      {isCard && transErr && (
        <div className="mt-2 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-[11px] text-rose-600 dark:text-rose-300">
          {transErr}
        </div>
      )}

      {showNativeRich ? (
        <div className={isCard ? 'mt-3' : 'my-0.5'}>
          <NativeRichMailBody
            messageId={msg.id}
            html={activeRichHTML}
            variant={isOriginalMode ? 'original' : 'rich'}
            attachments={msg.attachments}
            resolvedTheme={resolvedTheme}
            allowRemoteImages={allowRemoteImages}
            expanded={expanded}
            forceCollapsible={Boolean(msg.html_truncated && !hasCachedFullHTML)}
            loadingFullContent={loadingFullContent}
            collapseMaxHeight={isCard ? CARD_RICH_COLLAPSE_MAX_PX : BUBBLE_RICH_COLLAPSE_MAX_PX}
            collapseTriggerHeight={isCard ? CARD_RICH_COLLAPSE_TRIGGER_PX : BUBBLE_RICH_COLLAPSE_TRIGGER_PX}
            onToggleExpand={onToggleExpand}
            onContentResize={onContentResize}
            expandLabel={tr('展开正文 ▾', 'Expand body ▾')}
            collapseLabel={tr('收起正文 ▴', 'Collapse ▴')}
            loadingLabel={tr('加载全文…', 'Loading…')}
          />
        </div>
      ) : (
        <>
          {displayedText && (
            <div
              className={`${
                isCard
                  ? 'mt-3 text-[#1d1d1f] dark:text-tg-text'
                  : isOutbound
                  ? 'text-[#14263b] dark:text-[#eef5ff]'
                  : 'text-[#1d1d1f] dark:text-tg-text'
              } text-[14px] leading-[1.55] whitespace-pre-wrap break-words ${
                isLongText && !expanded ? 'tg-fade-mask pb-2' : ''
              }`}
            >
              {renderLinkedText(displayedText)}
            </div>
          )}

          {isLongText && (
            <div className={`${isCard ? 'mt-1.5' : 'mt-1'} flex items-center justify-center`}>
              <button
                type="button"
                onClick={onToggleExpand}
                className="px-3 py-0.5 rounded-full bg-slate-100/90 hover:bg-slate-200/80 dark:bg-tg-elevated dark:hover:bg-tg-hover text-[11px] font-semibold text-tg-accent-ink dark:text-tg-accent-bright shadow-2xs transition-colors cursor-pointer"
              >
                {loadingFullContent
                  ? tr('加载全文…', 'Loading…')
                  : expanded
                  ? tr('收起正文 ▴', 'Collapse ▴')
                  : tr('展开正文 ▾', 'Expand body ▾')}
              </button>
            </div>
          )}
        </>
      )}

      {!isCard && transErr && (
        <div className="mt-1.5 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-[11px] text-rose-600 dark:text-rose-300">
          {transErr}
        </div>
      )}

      {isCard && msg.has_html && (
        <TelegramBodyModeSwitcher
          variant="card"
          effectiveBodyMode={effectiveBodyMode}
          onChangeMode={onChangeModeOverride}
          onOpenHTMLModal={onOpenHTMLModal}
        />
      )}

      {msg.otp_code && !hideInlineOTPActions && (
        <div className="mt-2 rounded-xl overflow-hidden border border-emerald-200/90 dark:border-emerald-800/60 bg-emerald-50/90 dark:bg-emerald-950/45">
          <div className="px-3 py-1.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 min-w-0">
              <KeyRound className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="text-[11px] text-emerald-800 dark:text-emerald-300 font-medium">
                {tr('验证码', 'OTP')}
              </span>
            </div>
            <span className="font-mono text-base font-bold tracking-widest text-emerald-950 dark:text-emerald-100 select-all tabular-nums">
              {msg.otp_code}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onCopyTextWithKey(msg.otp_code, msg.id)}
            className={`w-full py-1.5 text-xs font-semibold flex items-center justify-center gap-1.5 border-t transition-colors cursor-pointer tabular-nums ${
              isCopiedOTP
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-emerald-500/12 hover:bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 border-emerald-200/80 dark:border-emerald-800/60'
            }`}
          >
            {isCopiedOTP ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>
              {isCopiedOTP
                ? tr(`已复制 ${msg.otp_code}`, `Copied ${msg.otp_code}`)
                : tr(`复制验证码 ${msg.otp_code}`, `Copy OTP ${msg.otp_code}`)}
            </span>
          </button>
        </div>
      )}

      {smartActionLink && !hideInlineOTPActions && (
        <div className="mt-2 grid grid-cols-5 gap-1.5">
          <a
            href={smartActionLink.url}
            target="_blank"
            rel="noopener noreferrer"
            title={smartActionLink.url}
            className="col-span-3 py-1.5 px-2.5 rounded-xl bg-tg-accent/12 hover:bg-tg-accent/20 dark:bg-tg-accent/25 dark:hover:bg-tg-accent/35 text-tg-accent-ink dark:text-tg-accent-bright text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors min-w-0"
          >
            <Link2 className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {smartActionLink.isVerify
                ? tr('打开确认链接', 'Verify Link')
                : formatSmartActionButtonLabel(smartActionLink, isEn)}
            </span>
            <ExternalLink className="w-3 h-3 shrink-0 opacity-80" />
          </a>

          <button
            type="button"
            onClick={() => onCopyTextWithKey(smartActionLink.url, `verify:${msg.id}`)}
            className={`col-span-2 py-1.5 px-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer ${
              isCopiedVerify
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-tg-elevated dark:hover:bg-tg-hover text-slate-700 dark:text-slate-200'
            }`}
          >
            {isCopiedVerify ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{isCopiedVerify ? tr('已复制', 'Copied') : tr('复制链接', 'Copy Link')}</span>
          </button>
        </div>
      )}

      {inlineImages.length > 0 && (
        <div
          className={`mt-2.5 ${
            inlineImages.length > 1
              ? `grid grid-cols-2 gap-2 max-w-full ${
                  isCard ? 'sm:max-w-[500px]' : 'sm:max-w-[448px]'
                }`
              : 'flex flex-wrap gap-2'
          }`}
        >
          {inlineImages.map((att) => {
            const isMultiImage = inlineImages.length > 1;
            const inlineUrl = api.getAttachmentUrl(msg.id, att.id, true);
            const downloadUrl = api.getAttachmentUrl(msg.id, att.id, false);
            const canPreview = Boolean(onPreviewAttachment);
            const isLoaded = Boolean(loadedImageIds[att.id]);

            return (
              <div
                key={att.id}
                className={`group/attimg flex flex-col rounded-[12px] bg-white/88 hover:bg-white dark:bg-black/26 dark:hover:bg-black/36 border border-black/[0.08] dark:border-white/[0.11] shadow-2xs overflow-hidden transition-colors ${
                  isMultiImage
                    ? 'w-full min-w-[128px] sm:w-[216px]'
                    : isCard
                    ? 'max-w-full sm:max-w-[420px]'
                    : 'max-w-full sm:max-w-[360px]'
                }`}
              >
                <a
                  href={canPreview ? inlineUrl : downloadUrl}
                  download={canPreview ? undefined : att.filename}
                  onClick={(e) => {
                    if (canPreview && onPreviewAttachment) {
                      e.preventDefault();
                      onPreviewAttachment(att);
                      return;
                    }
                    handleAttachmentLinkClick(e, msg.id, att.id, att.filename);
                  }}
                  title={
                    canPreview
                      ? tr('点击查看大图', 'Click to view full image')
                      : tr('点击下载附件', 'Click to download')
                  }
                  className={`relative flex items-center justify-center bg-slate-50/90 dark:bg-slate-950/45 overflow-hidden ${
                    canPreview ? 'cursor-zoom-in' : 'cursor-pointer'
                  } ${
                    isMultiImage
                      ? 'h-[136px] sm:h-[148px] w-full'
                      : `min-w-[180px] sm:min-w-[220px] ${
                          !isLoaded ? 'min-h-[112px]' : 'min-h-[64px]'
                        }`
                  }`}
                >
                  {!isLoaded && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/[0.03] dark:bg-white/[0.04] animate-pulse pointer-events-none">
                      <ImageIcon className="w-5 h-5 text-slate-400/70 dark:text-slate-500/70" />
                    </div>
                  )}
                  <img
                    src={inlineUrl}
                    alt={att.filename}
                    loading="lazy"
                    decoding="async"
                    onLoad={() => {
                      setLoadedImageIds((prev) =>
                        prev[att.id] ? prev : { ...prev, [att.id]: true }
                      );
                      onContentResize();
                    }}
                    onError={() => {
                      setFailedImageIds((prev) =>
                        prev[att.id] ? prev : { ...prev, [att.id]: true }
                      );
                      onContentResize();
                    }}
                    className={`block object-contain transition-opacity duration-150 ${
                      isMultiImage
                        ? 'max-w-full max-h-full w-auto h-auto'
                        : 'max-w-full max-h-[240px] w-auto h-auto'
                    } ${isLoaded ? 'opacity-100' : 'opacity-0'}`}
                  />
                  {canPreview && isLoaded && (
                    <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded-md bg-slate-950/55 text-white text-[10px] font-medium backdrop-blur-xs opacity-0 group-hover/attimg:opacity-100 transition-opacity pointer-events-none inline-flex items-center gap-1">
                      <Eye className="w-3 h-3" />
                      <span>{tr('预览', 'View')}</span>
                    </span>
                  )}
                </a>

                <div className="flex items-center justify-between border-t border-black/[0.06] dark:border-white/[0.08] bg-white/85 dark:bg-black/20">
                  <a
                    href={canPreview ? inlineUrl : downloadUrl}
                    download={canPreview ? undefined : att.filename}
                    onClick={(e) => {
                      if (canPreview && onPreviewAttachment) {
                        e.preventDefault();
                        onPreviewAttachment(att);
                        return;
                      }
                      handleAttachmentLinkClick(e, msg.id, att.id, att.filename);
                    }}
                    title={`${att.filename} (${formatTGBytes(att.size)})`}
                    className="min-w-0 flex-1 flex items-center justify-between gap-2 pl-2.5 pr-2 py-1.5 cursor-pointer"
                  >
                    <span className="text-[11.5px] font-medium text-[#1d1d1f] dark:text-tg-text truncate">
                      {att.filename}
                    </span>
                    <span className="text-[10.5px] text-[#86868b] dark:text-tg-muted tabular-nums shrink-0">
                      {formatTGBytes(att.size)}
                    </span>
                  </a>
                  <a
                    href={downloadUrl}
                    download={att.filename}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleAttachmentLinkClick(e, msg.id, att.id, att.filename);
                    }}
                    title={tr('下载原文件', 'Download original file')}
                    aria-label={tr('下载原文件', 'Download original file')}
                    className="px-2.5 py-1.5 self-stretch flex items-center border-l border-black/[0.06] dark:border-white/[0.08] hover:bg-black/[0.04] dark:hover:bg-white/[0.08] text-tg-accent dark:text-tg-accent-soft shrink-0 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {fileAttachments.length > 0 && (
        <div className={`${inlineImages.length > 0 ? 'mt-2' : 'mt-2.5'} flex flex-wrap gap-2`}>
          {fileAttachments.map((att) => {
            const badge = getAttachmentKindBadge(att.filename, att.content_type);
            const previewKind = getAttachmentPreviewKind(att);
            const downloadUrl = api.getAttachmentUrl(msg.id, att.id, false);
            const canPreview = Boolean(previewKind && onPreviewAttachment);

            return (
              <div
                key={att.id}
                className="inline-flex items-center rounded-[12px] bg-white/80 hover:bg-white dark:bg-black/24 dark:hover:bg-black/34 border border-black/[0.07] dark:border-white/[0.09] transition-colors max-w-full shadow-2xs overflow-hidden"
              >
                <a
                  href={downloadUrl}
                  download={canPreview ? undefined : att.filename}
                  onClick={(e) => {
                    if (canPreview && onPreviewAttachment) {
                      e.preventDefault();
                      onPreviewAttachment(att);
                      return;
                    }
                    handleAttachmentLinkClick(e, msg.id, att.id, att.filename);
                  }}
                  title={
                    canPreview
                      ? tr('点击预览附件', 'Click to preview')
                      : tr('点击下载附件', 'Click to download')
                  }
                  className="inline-flex items-center gap-2.5 pl-3 pr-2 py-2 min-w-0 cursor-pointer"
                >
                  <span className={`px-1.5 py-1 rounded-md text-[10px] font-bold shrink-0 ${badge.cls}`}>{badge.ext}</span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#1d1d1f] dark:text-tg-text truncate max-w-[180px]">{att.filename}</div>
                    <div className="text-[10.5px] text-[#86868b] dark:text-tg-muted tabular-nums flex items-center gap-1">
                      <span>{badge.ext} · {formatTGBytes(att.size)}</span>
                      {canPreview && <Eye className="w-3 h-3 text-tg-accent dark:text-tg-accent-soft inline shrink-0" />}
                    </div>
                  </div>
                </a>
                <a
                  href={downloadUrl}
                  download={att.filename}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleAttachmentLinkClick(e, msg.id, att.id, att.filename);
                  }}
                  title={tr('下载原文件', 'Download original file')}
                  aria-label={tr('下载原文件', 'Download original file')}
                  className="px-2.5 self-stretch flex items-center border-l border-black/[0.06] dark:border-white/[0.08] hover:bg-black/[0.04] dark:hover:bg-white/[0.07] text-tg-accent dark:text-tg-accent-soft shrink-0 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                </a>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
};
