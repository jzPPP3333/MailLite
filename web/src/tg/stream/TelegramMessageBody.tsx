import React, { useEffect, useMemo, useState } from 'react';
import {
  Check, Copy, Download, ExternalLink, Eye, Film, Image as ImageIcon, KeyRound, Link2,
} from 'lucide-react';
import { api, type Attachment, type ChatBubbleMessage } from '../../api/client';
import {
  getAttachmentPreviewKind,
  partitionMessageAttachments,
} from '../../components/AttachmentPreviewModal';
import { VideoThumbnailPreview } from '../../components/VideoThumbnailPreview';
import { getProviderDotColor } from '../../components/ProviderBadge';
import { useI18n } from '../../i18n';
import { handleAttachmentLinkClick } from '../../platform/bridge';
import type { DefaultMailBodyMode } from '../../mailPrefs';
import type { ResolvedTheme } from '../../theme';
import {
  formatSmartActionButtonLabel,
  resolveSmartMailActionLink,
  type SmartMailActionLink,
} from '../../utils/mailActionLink';
import { NativeRichMailBody } from '../NativeRichMailBody';
import {
  estimateBubbleVisualLength, extractDistinctToAddress, formatTGBytes,
  getAttachmentKindBadge, normalizeBubbleText, renderLinkedText,
} from '../tgUtils';

const COLLAPSE_CHAR_LIMIT = 900;
const COLLAPSE_CHAR_TRIGGER = 1150;
const COLLAPSE_LINE_LIMIT = 18;
const COLLAPSE_LINE_TRIGGER = 24;
const BUBBLE_RICH_COLLAPSE_MAX_PX = 540;
const BUBBLE_RICH_COLLAPSE_TRIGGER_PX = 680;
const CARD_RICH_COLLAPSE_MAX_PX = 640;
const CARD_RICH_COLLAPSE_TRIGGER_PX = 800;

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

  const { inlineMedia, fileAttachments } = useMemo(
    () => partitionMessageAttachments(msg.attachments, failedImageIds),
    [msg.attachments, failedImageIds]
  );

  const hasPrecedingBody = Boolean(
    showNativeRich ||
      displayedText ||
      (msg.otp_code && !hideInlineOTPActions) ||
      (smartActionLink && !hideInlineOTPActions)
  );
  const compactTileBorderCls = isOutbound
    ? 'border border-black/[0.10] dark:border-white/[0.16]'
    : 'border border-black/[0.09] dark:border-white/[0.11]';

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
              } text-[15px] leading-[1.6] whitespace-pre-wrap break-words ${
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

      {inlineMedia.length > 0 && (() => {
        let imageCounter = 0;
        let videoCounter = 0;
        return (
        <div
          data-allhub-inline-images-layout="compact-strip"
          className={`${hasPrecedingBody ? 'mt-2' : 'mt-0.5'} flex flex-wrap items-start gap-1.5 max-w-full`}
        >
          {inlineMedia.map((att) => {
            const isVideo = getAttachmentPreviewKind(att) === 'video';
            const order = isVideo ? ++videoCounter : ++imageCounter;
            const inlineUrl = api.getAttachmentUrl(msg.id, att.id, true);
            const downloadUrl = api.getAttachmentUrl(msg.id, att.id, false);
            const canPreview = Boolean(onPreviewAttachment);
            const isLoaded = Boolean(loadedImageIds[att.id]);
            const sizeLabel =
              att.size > 0
                ? formatTGBytes(att.size)
                : isVideo
                ? tr('视频', 'Video')
                : tr('图片', 'Image');
            const badgeText = isVideo
              ? tr(`视频${order}`, `Vid ${order}`)
              : tr(`图${order}`, `#${order}`);
            const fullBadgeText = isVideo
              ? tr(`视频 ${order}`, `Video ${order}`)
              : tr(`图 ${order}`, `Img ${order}`);

            return (
              <div
                key={att.id}
                data-bubble-image-order={isVideo ? undefined : order}
                data-bubble-video-order={isVideo ? order : undefined}
                className={`${
                  isVideo ? 'group/attvid' : 'group/attimg'
                } relative h-[76px] shrink-0 rounded-[10px] shadow-2xs overflow-hidden transition-shadow hover:ring-1 hover:ring-tg-accent/60 dark:hover:ring-tg-accent-soft/65 ${compactTileBorderCls} ${
                  isVideo
                    ? 'w-[124px] bg-slate-900/92 dark:bg-black/75'
                    : `min-w-[56px] max-w-[148px] bg-slate-100/90 dark:bg-black/35 ${
                        isLoaded ? 'w-auto' : 'w-[96px]'
                      }`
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
                      ? isVideo
                        ? `${fullBadgeText} · ${att.filename} (${sizeLabel}) · ${tr('点击播放视频', 'Click to play video')}`
                        : `${fullBadgeText} · ${att.filename} (${sizeLabel}) · ${tr('点击查看大图', 'Click to view full image')}`
                      : `${fullBadgeText} · ${att.filename} (${sizeLabel}) · ${tr('点击下载附件', 'Click to download')}`
                  }
                  aria-label={
                    canPreview
                      ? `${fullBadgeText} ${att.filename} (${sizeLabel})`
                      : `${tr('下载附件', 'Download')} ${fullBadgeText} ${att.filename}`
                  }
                  className={`relative block h-full w-full overflow-hidden ${
                    canPreview
                      ? isVideo
                        ? 'cursor-pointer'
                        : 'cursor-zoom-in'
                      : 'cursor-pointer'
                  }`}
                >
                  {isVideo ? (
                    <VideoThumbnailPreview
                      src={inlineUrl}
                      variant="detail"
                      fillContainer
                      onReady={onContentResize}
                      onError={() => {
                        setFailedImageIds((prev) =>
                          prev[att.id] ? prev : { ...prev, [att.id]: true }
                        );
                        onContentResize();
                      }}
                    />
                  ) : (
                    <>
                      {!isLoaded && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/[0.03] dark:bg-white/[0.05] animate-pulse pointer-events-none">
                          <ImageIcon className="w-4 h-4 text-slate-400/75 dark:text-slate-500/75" />
                        </div>
                      )}
                      <img
                        ref={(el) => {
                          if (
                            el &&
                            el.complete &&
                            el.naturalWidth > 0 &&
                            !loadedImageIds[att.id]
                          ) {
                            setLoadedImageIds((prev) =>
                              prev[att.id] ? prev : { ...prev, [att.id]: true }
                            );
                            queueMicrotask(() => onContentResize());
                          }
                        }}
                        src={inlineUrl}
                        alt={`${fullBadgeText} ${att.filename}`}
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
                        className={`block h-[76px] w-auto min-w-[56px] max-w-[148px] object-cover transition-all duration-150 group-hover/attimg:scale-[1.03] ${
                          isLoaded ? 'opacity-100' : 'opacity-0'
                        }`}
                      />
                    </>
                  )}
                  {/* 左下角极简贴边编号角标（图片按 图1/图2、视频按 视频1/视频2 独立编号） */}
                  <span className="pointer-events-none absolute bottom-0 left-0 px-1.5 py-[2px] rounded-tr-[6px] bg-slate-950/72 dark:bg-black/78 text-white text-[10px] font-semibold leading-none tracking-tight tabular-nums backdrop-blur-[2px]">
                    {badgeText}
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
                  className={`absolute top-1.5 right-1.5 w-6 h-6 rounded-[7px] bg-slate-950/65 hover:bg-slate-950/85 border border-white/15 text-white backdrop-blur-xs flex items-center justify-center opacity-0 pointer-events-none ${
                    isVideo
                      ? 'group-hover/attvid:opacity-100 group-hover/attvid:pointer-events-auto'
                      : 'group-hover/attimg:opacity-100 group-hover/attimg:pointer-events-auto'
                  } focus-visible:opacity-100 focus-visible:pointer-events-auto transition-opacity`}
                >
                  <Download className="w-3.5 h-3.5" />
                </a>
              </div>
            );
          })}
        </div>
        );
      })()}

      {fileAttachments.length > 0 && (
        <div
          className={`${
            inlineMedia.length > 0
              ? 'mt-1.5'
              : hasPrecedingBody
              ? 'mt-2'
              : 'mt-0.5'
          } flex flex-wrap gap-2`}
        >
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
                      ? previewKind === 'video'
                        ? tr('点击播放视频', 'Click to play video')
                        : tr('点击预览附件', 'Click to preview')
                      : tr('点击下载附件', 'Click to download')
                  }
                  className="inline-flex items-center gap-2.5 pl-3 pr-2 py-2 min-w-0 cursor-pointer"
                >
                  <span className={`px-1.5 py-1 rounded-md text-[10px] font-bold shrink-0 ${badge.cls}`}>{badge.ext}</span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#1d1d1f] dark:text-tg-text truncate max-w-[180px]">{att.filename}</div>
                    <div className="text-[10.5px] text-[#86868b] dark:text-tg-muted tabular-nums flex items-center gap-1">
                      <span>{badge.ext} · {formatTGBytes(att.size)}</span>
                      {canPreview &&
                        (previewKind === 'video' ? (
                          <Film className="w-3 h-3 text-tg-accent dark:text-tg-accent-soft inline shrink-0" />
                        ) : (
                          <Eye className="w-3 h-3 text-tg-accent dark:text-tg-accent-soft inline shrink-0" />
                        ))}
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
