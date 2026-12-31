import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check, ChevronDown, ChevronUp, Copy, ExternalLink, Image as ImageIcon, KeyRound, Link2, Loader2,
} from 'lucide-react';
import { type Attachment, type ChatBubbleMessage } from '../../api/client';
import { MessageAttachmentTray } from '../../components/MessageAttachmentTray';
import { CompactAccountLabelText } from '../../components/CompactAccountLabelText';
import { getProviderDotColor } from '../../components/ProviderBadge';
import { useI18n } from '../../i18n';
import {
  resolveInitialMailRemoteMode,
  useMailDisplayPrefs,
  type DefaultMailBodyMode,
} from '../../mailPrefs';
import type { ResolvedTheme } from '../../theme';
import {
  resolveAccountCompactLabel,
  type CompactAccountLike,
} from '../../utils/accountCompactLabel';
import {
  BUBBLE_MAX_HEIGHT_DEFAULT,
  computeBubbleCollapseMetrics,
} from '../../utils/bubbleHeight';
import {
  formatSmartActionButtonLabel,
  resolveSmartMailActionLink,
  type SmartMailActionLink,
} from '../../utils/mailActionLink';
import { hasExternalImageCandidateInHTML } from '../../utils/mailUnsubscribe';
import { NativeRichMailBody } from '../NativeRichMailBody';
import { IS_LITE_EDITION } from '../../edition';
import {
  extractDistinctRecipientTarget,
  resolveMailRouteDisplay,
} from '../../utils/mailRouteDisplay';
import { requestOTPDiagnose } from '../../utils/otpRadarBus';
import { resolveStableRichCollapseState } from '../../utils/tgScrollState';
import {
  estimateBubbleVisualLength, normalizeBubbleText, renderLinkedText,
} from '../tgUtils';

const MAX_SMART_ACTION_CACHE_ENTRIES = 500;
const smartActionLinkCache = new Map<string, SmartMailActionLink | null>();

function resolveCachedSmartMailActionLink(msg: ChatBubbleMessage): SmartMailActionLink | null {
  const htmlLen = msg.html_body ? msg.html_body.length : 0;
  const textLen = msg.text_body ? msg.text_body.length : 0;
  const cacheKey =
    msg.id > 0
      ? `${msg.id}|${msg.verify_url || ''}|${htmlLen}|${textLen}|${msg.direction || ''}`
      : '';
  if (cacheKey && smartActionLinkCache.has(cacheKey)) {
    return smartActionLinkCache.get(cacheKey) ?? null;
  }
  const computed = resolveSmartMailActionLink({
    verifyUrl: msg.verify_url,
    subject: msg.subject,
    htmlBody: msg.html_body,
    textBody: msg.text_body,
    direction: msg.direction,
  });
  if (cacheKey) {
    if (smartActionLinkCache.size >= MAX_SMART_ACTION_CACHE_ENTRIES) {
      const oldest = smartActionLinkCache.keys().next().value;
      if (oldest !== undefined) smartActionLinkCache.delete(oldest);
    }
    smartActionLinkCache.set(cacheKey, computed);
  }
  return computed;
}

export interface ResolvedMessageBodyState {
  effectiveBodyMode: DefaultMailBodyMode;
  isOriginalMode: boolean;
  activeRichHTML: string;
  showNativeRich: boolean;
  rawBody: string;
  isLongText: boolean;
  isServerTruncated: boolean;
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
  bubbleMaxHeight?: number;
  collapseLongBubbles?: boolean;
  variant?: 'card' | 'bubble';
}): ResolvedMessageBodyState {
  const {
    msg,
    defaultBodyMode,
    overrideMode,
    isTranslatedOpen,
    expanded,
    fullText,
    fullHTML,
    fullTransHTML,
    bubbleMaxHeight = BUBBLE_MAX_HEIGHT_DEFAULT,
    collapseLongBubbles = true,
    variant = 'bubble',
  } = params;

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
  const collapseMetrics = computeBubbleCollapseMetrics(bubbleMaxHeight, variant);

  const visualCharLen = estimateBubbleVisualLength(rawBody);
  const isServerTruncated = Boolean(
    (msg.text_truncated && fullText === undefined) ||
      (msg.html_truncated && fullHTML === undefined && effectiveBodyMode !== 'plain' && !activeRichHTML)
  );
  const isLongText = Boolean(
    isServerTruncated ||
      (collapseLongBubbles &&
        (visualCharLen > collapseMetrics.plainCharTrigger ||
          lineCount > collapseMetrics.plainLineTrigger))
  );

  // 未展开且开启自动折叠时仅对超长文本施加宽松 DOM 渲染上限，实际可见高度由容器 maxHeight 精确裁切
  const displayedText =
    collapseLongBubbles &&
    !expanded &&
    (lineCount > collapseMetrics.plainSafeLineCap || rawBody.length > collapseMetrics.plainSafeCharCap)
      ? rawBody
          .split('\n')
          .slice(0, collapseMetrics.plainSafeLineCap)
          .join('\n')
          .slice(0, collapseMetrics.plainSafeCharCap)
          .trimEnd()
      : rawBody;

  const smartActionLink = resolveCachedSmartMailActionLink(msg);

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
    isServerTruncated,
    displayedText,
    hasRichExtras,
    smartActionLink,
  };
}

export const TelegramMessageAccountBadge: React.FC<{
  msg: ChatBubbleMessage;
  accounts?: readonly CompactAccountLike[];
  copied: boolean;
  onCopy: () => void;
  showAccountChip?: boolean;
}> = ({ msg, accounts = [], copied, onCopy, showAccountChip = true }) => {
  const { tr } = useI18n();
  const { badgeTooltip } = resolveMailRouteDisplay(msg, tr);
  const compactLabel = resolveAccountCompactLabel(
    {
      accountId: msg.account_id,
      accountEmail: msg.account_email,
      accountName: msg.account_name,
    },
    accounts
  );
  const rawMbox = (msg.mailbox || '').trim().toUpperCase();
  const isSpamMailbox =
    msg.direction !== 'outbound' && rawMbox !== '' && rawMbox !== 'INBOX';

  if (!isSpamMailbox && !showAccountChip) {
    return null;
  }

  return (
    <div className="inline-flex items-center gap-1 shrink-0">
      {isSpamMailbox && (
        <span
          title={tr(`垃圾箱巡检发现 (${msg.mailbox})`, `Found in spam/junk folder (${msg.mailbox})`)}
          className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-medium"
        >
          {tr('垃圾箱', 'Spam')}
        </span>
      )}
      {showAccountChip && (
        <button
          type="button"
          data-allhub-bubble-account={msg.account_email}
          onClick={onCopy}
          title={badgeTooltip}
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] leading-[1.35] font-medium min-w-0 max-w-[205px] overflow-hidden transition-colors cursor-pointer ${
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
              <CompactAccountLabelText label={compactLabel} className="leading-[1.35]" />
            </>
          )}
        </button>
      )}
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
  accountProxyMode?: string;
  bubbleMaxHeight?: number;
  collapseLongBubbles?: boolean;
  transErr?: string;
  copiedId: string | number | null;
  hideInlineOTPActions?: boolean;
  /** 气泡模式下附件已外置至文字气泡上方独立托盘，不再在气泡内部重复渲染 */
  hideAttachments?: boolean;
  onToggleExpand: () => void;
  onContentResize: () => void;
  onCopyTextWithKey: (val: string, key: string | number) => void;
  onChangeModeOverride: (mode: DefaultMailBodyMode) => void;
  onOpenHTMLModal: () => void;
  onPreviewAttachment?: (att: Attachment) => void;
  prioritizeImages?: boolean;
  highlightTerms?: readonly string[];
  onDiagnoseOTP?: (msgId: number) => void;
}

const TelegramMessageBodyInner: React.FC<TelegramMessageBodyProps> = ({
  variant, isOutbound = false, msg, bodyState, expanded, hasCachedFullHTML, loadingFullContent,
  resolvedTheme, allowRemoteImages, accountProxyMode, bubbleMaxHeight = BUBBLE_MAX_HEIGHT_DEFAULT,
  collapseLongBubbles = true,
  transErr, copiedId, hideInlineOTPActions = false,
  hideAttachments = false, onToggleExpand,
  onContentResize, onCopyTextWithKey, onChangeModeOverride, onOpenHTMLModal,
  onPreviewAttachment, prioritizeImages = true, highlightTerms, onDiagnoseOTP,
}) => {
  const onToggleExpandRef = useRef(onToggleExpand);
  onToggleExpandRef.current = onToggleExpand;
  const onContentResizeRef = useRef(onContentResize);
  onContentResizeRef.current = onContentResize;
  const onCopyTextWithKeyRef = useRef(onCopyTextWithKey);
  onCopyTextWithKeyRef.current = onCopyTextWithKey;
  const onChangeModeOverrideRef = useRef(onChangeModeOverride);
  onChangeModeOverrideRef.current = onChangeModeOverride;
  const onOpenHTMLModalRef = useRef(onOpenHTMLModal);
  onOpenHTMLModalRef.current = onOpenHTMLModal;
  const onPreviewAttachmentRef = useRef(onPreviewAttachment);
  onPreviewAttachmentRef.current = onPreviewAttachment;
  const onDiagnoseOTPRef = useRef(onDiagnoseOTP);
  onDiagnoseOTPRef.current = onDiagnoseOTP;
  const { isEn, tr } = useI18n();
  const { remoteImagePolicy } = useMailDisplayPrefs();
  const [proxyImageOverrideForMsgId, setProxyImageOverrideForMsgId] = useState<
    number | null
  >(null);
  const resolvedAccountProxyMode = (
    accountProxyMode ||
    msg.account_proxy_mode ||
    ''
  ).trim();
  const isCustomProxyAccount =
    resolvedAccountProxyMode.toLowerCase() === 'custom';
  const proxyImagesUnlocked =
    isCustomProxyAccount && proxyImageOverrideForMsgId === msg.id;
  const effectiveRemoteImageMode = IS_LITE_EDITION
    ? 'strict'
    : proxyImagesUnlocked
    ? 'proxy'
    : !allowRemoteImages
    ? 'strict'
    : resolveInitialMailRemoteMode(remoteImagePolicy, resolvedAccountProxyMode);
  const {
    effectiveBodyMode,
    isOriginalMode,
    activeRichHTML,
    showNativeRich,
    isLongText,
    isServerTruncated,
    displayedText,
    rawBody,
    smartActionLink: stateActionLink,
  } = bodyState;
  const showCustomProxyLoadImagesPill = useMemo(
    () =>
      !IS_LITE_EDITION &&
      isCustomProxyAccount &&
      effectiveRemoteImageMode === 'strict' &&
      effectiveBodyMode !== 'plain' &&
      hasExternalImageCandidateInHTML(
        activeRichHTML || msg.html_body,
        msg.has_remote_images
      ),
    [
      isCustomProxyAccount,
      effectiveRemoteImageMode,
      effectiveBodyMode,
      activeRichHTML,
      msg.html_body,
      msg.has_remote_images,
    ]
  );
  // 收起动画期间渲染期同步保留完整文本，消除点击收起第 0 帧闪回截断摘要导致的高度瞬跳
  const [holdFullTextForCollapse, setHoldFullTextForCollapse] = useState(false);
  const [prevExpandedState, setPrevExpandedState] = useState(expanded);
  const justCollapsedPlain = prevExpandedState && !expanded;
  if (expanded !== prevExpandedState) {
    setPrevExpandedState(expanded);
    if (prevExpandedState && !expanded) {
      setHoldFullTextForCollapse(true);
    } else if (expanded && holdFullTextForCollapse) {
      setHoldFullTextForCollapse(false);
    }
  }
  useEffect(() => {
    if (!holdFullTextForCollapse) return;
    const timer = window.setTimeout(() => setHoldFullTextForCollapse(false), 460);
    return () => window.clearTimeout(timer);
  }, [holdFullTextForCollapse]);
  const visiblePlainText =
    expanded || holdFullTextForCollapse || justCollapsedPlain
      ? rawBody
      : displayedText;
  const collapseMetrics = useMemo(
    () => computeBubbleCollapseMetrics(bubbleMaxHeight, variant),
    [bubbleMaxHeight, variant]
  );
  const plainTextRef = useRef<HTMLDivElement | null>(null);
  const [isPlainMeasuredLong, setIsPlainMeasuredLong] = useState<boolean>(isLongText);

  useLayoutEffect(() => {
    if (showNativeRich || !displayedText || !collapseLongBubbles) {
      setIsPlainMeasuredLong(false);
      return;
    }
    const el = plainTextRef.current;
    if (!el) {
      setIsPlainMeasuredLong(isLongText);
      return;
    }
    let measuredLongLocal = false;
    const measure = (resetHysteresis: boolean) => {
      const contentH = el.scrollHeight || 0;
      const nextLong = resolveStableRichCollapseState({
        collapsible: collapseLongBubbles,
        forceCollapsible: isServerTruncated,
        measuredHeight: contentH,
        collapseTriggerHeight: collapseMetrics.triggerHeight,
        collapseMaxHeight: collapseMetrics.maxHeight,
        prevIsLong: resetHysteresis ? false : measuredLongLocal,
      });
      measuredLongLocal = nextLong;
      setIsPlainMeasuredLong((prev) => (prev !== nextLong ? nextLong : prev));
    };
    measure(true);
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const ro = new ResizeObserver(() => measure(false));
    ro.observe(el);
    return () => ro.disconnect();
  }, [
    showNativeRich,
    displayedText,
    collapseLongBubbles,
    isLongText,
    isServerTruncated,
    collapseMetrics.maxHeight,
    collapseMetrics.triggerHeight,
  ]);

  const needsServerFullHTML = Boolean(msg.html_truncated && !hasCachedFullHTML);
  const showPlainCollapse = Boolean(
    isServerTruncated || (collapseLongBubbles && isPlainMeasuredLong)
  );
  const shouldClampPlain = showPlainCollapse && !expanded;
  const plainStageRef = useRef<HTMLDivElement | null>(null);
  const prevPlainExpandedRef = useRef(expanded);
  const plainExpandSettledRef = useRef(expanded);
  const plainExpandRoRef = useRef<ResizeObserver | null>(null);
  const [plainAnimatedMaxHeight, setPlainAnimatedMaxHeight] = useState<number | undefined>(() =>
    showPlainCollapse && !expanded ? collapseMetrics.maxHeight : undefined
  );
  useLayoutEffect(() => {
    const wasExpanded = prevPlainExpandedRef.current;
    prevPlainExpandedRef.current = expanded;
    plainExpandRoRef.current?.disconnect();
    plainExpandRoRef.current = null;

    if (!showPlainCollapse) {
      plainExpandSettledRef.current = expanded;
      setPlainAnimatedMaxHeight(undefined);
      return;
    }

    if (!expanded) {
      plainExpandSettledRef.current = false;
      if (wasExpanded) {
        const stageEl = plainStageRef.current;
        const innerEl = plainTextRef.current;
        const measuredPx = Math.ceil(
          (plainAnimatedMaxHeight !== undefined
            ? stageEl?.getBoundingClientRect().height
            : innerEl?.getBoundingClientRect().height ||
              stageEl?.getBoundingClientRect().height) ||
            stageEl?.scrollHeight ||
            collapseMetrics.maxHeight
        );
        const startH = Math.max(collapseMetrics.maxHeight, measuredPx);
        const reduced =
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (startH > collapseMetrics.maxHeight && !reduced && stageEl) {
          stageEl.style.overflow = 'clip';
          stageEl.style.maxHeight = `${startH}px`;
          void stageEl.offsetHeight;
          setPlainAnimatedMaxHeight(startH);
          const raf = requestAnimationFrame(() => {
            setPlainAnimatedMaxHeight(collapseMetrics.maxHeight);
          });
          return () => cancelAnimationFrame(raf);
        }
      }
      setPlainAnimatedMaxHeight(collapseMetrics.maxHeight);
      return;
    }

    if (!wasExpanded) {
      plainExpandSettledRef.current = false;
      const stageEl = plainStageRef.current;
      if (stageEl) {
        stageEl.style.overflow = 'clip';
        stageEl.style.maxHeight = `${collapseMetrics.maxHeight}px`;
        void stageEl.offsetHeight;
      }
      setPlainAnimatedMaxHeight(collapseMetrics.maxHeight);

      const settleExpanded = () => {
        if (plainExpandSettledRef.current) return;
        plainExpandSettledRef.current = true;
        plainExpandRoRef.current?.disconnect();
        plainExpandRoRef.current = null;
        setPlainAnimatedMaxHeight(undefined);
      };

      const raf = requestAnimationFrame(() => {
        if (plainExpandSettledRef.current) return;
        const measure = () => {
          if (plainExpandSettledRef.current) return;
          const target = plainStageRef.current;
          if (target) {
            setPlainAnimatedMaxHeight(
              Math.max(collapseMetrics.maxHeight, target.scrollHeight)
            );
          }
        };
        measure();
        if (typeof ResizeObserver !== 'undefined' && plainTextRef.current) {
          const ro = new ResizeObserver(measure);
          ro.observe(plainTextRef.current);
          plainExpandRoRef.current = ro;
        }
      });
      const fallbackTimer = window.setTimeout(settleExpanded, 480);

      return () => {
        cancelAnimationFrame(raf);
        window.clearTimeout(fallbackTimer);
        plainExpandRoRef.current?.disconnect();
        plainExpandRoRef.current = null;
      };
    }

    if (plainExpandSettledRef.current) {
      setPlainAnimatedMaxHeight(undefined);
    }
  }, [expanded, showPlainCollapse, collapseMetrics.maxHeight]);

  const handlePlainStageTransitionEnd = (
    e: React.TransitionEvent<HTMLDivElement>
  ) => {
    if (e.target !== plainStageRef.current || e.propertyName !== 'max-height') {
      return;
    }
    if (expanded) {
      plainExpandSettledRef.current = true;
      plainExpandRoRef.current?.disconnect();
      plainExpandRoRef.current = null;
      setPlainAnimatedMaxHeight(undefined);
    }
  };

  const appliedPlainMaxHeight = !showPlainCollapse
    ? undefined
    : !expanded
      ? justCollapsedPlain
        ? plainAnimatedMaxHeight
        : (plainAnimatedMaxHeight ?? collapseMetrics.maxHeight)
      : plainAnimatedMaxHeight;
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
  const isCopiedSubaddress = copiedId === `subaddr:${msg.id}`;
  const distinctSubaddress = IS_LITE_EDITION
    ? extractDistinctRecipientTarget(msg.account_email, msg.to_address)
    : '';
  const triggerDiagnoseOTP = () => {
    if (!IS_LITE_EDITION) return;
    if (onDiagnoseOTPRef.current) {
      onDiagnoseOTPRef.current(msg.id);
    } else {
      requestOTPDiagnose(msg.id);
    }
  };

  const hasPrecedingBody = Boolean(
    showNativeRich ||
      displayedText ||
      (msg.otp_code && !hideInlineOTPActions) ||
      (smartActionLink && !hideInlineOTPActions)
  );

  return (
    <>
      {isCard && transErr && (
        <div className="mt-2 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-[11px] text-rose-600 dark:text-rose-300">
          {transErr}
        </div>
      )}

      {showCustomProxyLoadImagesPill && (
        <div className={isCard ? 'mt-2.5' : 'mb-1.5'}>
          <button
            type="button"
            data-tg-proxy-load-images="1"
            onClick={(e) => {
              e.stopPropagation();
              setProxyImageOverrideForMsgId(msg.id);
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/12 hover:bg-amber-500/20 dark:bg-amber-500/20 dark:hover:bg-amber-500/28 border border-amber-500/25 text-amber-800 dark:text-amber-200 text-[11px] font-medium transition-colors cursor-pointer select-none"
          >
            <ImageIcon className="w-3 h-3 shrink-0 text-amber-600 dark:text-amber-300" />
            <span>
              {tr('经账号代理加载图片', 'Load images via account proxy')}
            </span>
          </button>
        </div>
      )}

      {IS_LITE_EDITION && distinctSubaddress && !isOutbound && (
        <div className={`${isCard ? 'mt-2' : 'mb-1'} flex items-center`}>
          <button
            type="button"
            data-privacy="identity"
            onClick={() => onCopyTextWithKeyRef.current(distinctSubaddress, `subaddr:${msg.id}`)}
            title={tr(
              `点击复制子地址 ${distinctSubaddress}`,
              `Click to copy sub-address ${distinctSubaddress}`
            )}
            className="inline-flex items-center gap-1 max-w-full px-1.5 py-0.5 rounded-md bg-emerald-500/10 hover:bg-emerald-500/18 border border-emerald-500/20 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300 transition-colors cursor-pointer"
          >
            <span className="opacity-70 shrink-0">→</span>
            <span className="truncate">{distinctSubaddress}</span>
            {isCopiedSubaddress ? (
              <Check className="w-2.5 h-2.5 shrink-0" />
            ) : (
              <Copy className="w-2.5 h-2.5 opacity-70 shrink-0" />
            )}
          </button>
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
            allowRemoteImages={effectiveRemoteImageMode !== 'strict'}
            remoteImageMode={effectiveRemoteImageMode}
            collapsible={collapseLongBubbles || needsServerFullHTML}
            expanded={expanded}
            forceCollapsible={needsServerFullHTML}
            loadingFullContent={loadingFullContent}
            collapseMaxHeight={collapseMetrics.maxHeight}
            collapseTriggerHeight={collapseMetrics.triggerHeight}
            onToggleExpand={onToggleExpandRef.current}
            onContentResize={onContentResizeRef.current}
            expandLabel={tr('展开正文 ▾', 'Expand body ▾')}
            collapseLabel={tr('收起正文 ▴', 'Collapse ▴')}
            loadingLabel={tr('加载全文…', 'Loading…')}
            prioritizeImages={prioritizeImages}
          />
        </div>
      ) : (
        <div className="relative">
          {visiblePlainText && (
            <div
              ref={plainStageRef}
              onTransitionEnd={handlePlainStageTransitionEnd}
              style={
                showPlainCollapse && appliedPlainMaxHeight !== undefined
                  ? { maxHeight: `${appliedPlainMaxHeight}px`, overflow: 'clip' }
                  : undefined
              }
              className={`${isCard ? 'mt-3 ' : ''}tg-body-expand-stage${
                shouldClampPlain ? ' tg-fade-mask pb-5' : ''
              }`.trim()}
            >
              <div
                ref={plainTextRef}
                data-privacy="content"
                className={`${
                  isCard
                    ? 'text-[#1d1d1f] dark:text-tg-text'
                    : isOutbound
                    ? 'text-[#14263b] dark:text-[#eef5ff]'
                    : 'text-[#1d1d1f] dark:text-tg-text'
                } text-[15px] leading-[1.6] whitespace-pre-wrap break-words`}
              >
                {renderLinkedText(visiblePlainText, highlightTerms)}
              </div>
            </div>
          )}

          {showPlainCollapse &&
            (!expanded ? (
              <div className="pointer-events-none absolute inset-x-0 bottom-0.5 flex items-center justify-center">
                <button
                  type="button"
                  data-allhub-bubble-expand-btn="collapsed"
                  onClick={onToggleExpandRef.current}
                  aria-expanded={false}
                  title={
                    loadingFullContent
                      ? tr('正在加载全文…', 'Loading full body…')
                      : tr('展开全文', 'Expand message')
                  }
                  aria-label={
                    loadingFullContent
                      ? tr('正在加载全文…', 'Loading full body…')
                      : tr('展开全文', 'Expand message')
                  }
                  className="pointer-events-auto w-7 h-7 rounded-full bg-white/95 hover:bg-white dark:bg-[#323236]/95 dark:hover:bg-[#3c3c42] border border-black/[0.09] dark:border-white/[0.14] text-[#48484a] hover:text-[#1d1d1f] dark:text-tg-text shadow-[0_1px_4px_rgba(15,23,42,0.10)] dark:shadow-[0_2px_8px_rgba(0,0,0,0.40)] flex items-center justify-center transition-all hover:scale-[1.04] cursor-pointer select-none"
                >
                  {loadingFullContent ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-tg-accent dark:text-tg-accent-soft" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 stroke-[2.2]" />
                  )}
                </button>
              </div>
            ) : (
              <div className={`${isCard ? 'mt-2' : 'mt-1.5'} flex items-center justify-center`}>
                <button
                  type="button"
                  data-allhub-bubble-expand-btn="expanded"
                  onClick={onToggleExpandRef.current}
                  aria-expanded={true}
                  title={tr('收起正文', 'Collapse message')}
                  aria-label={tr('收起正文', 'Collapse message')}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/90 hover:bg-white dark:bg-[#323236]/90 dark:hover:bg-[#3c3c42] border border-black/[0.08] dark:border-white/[0.13] text-[11px] font-medium text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white shadow-2xs transition-colors cursor-pointer select-none"
                >
                  <ChevronUp className="w-3 h-3 stroke-[2.2]" />
                  <span>{tr('收起', 'Collapse')}</span>
                </button>
              </div>
            ))}
        </div>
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
          onChangeMode={onChangeModeOverrideRef.current}
          onOpenHTMLModal={onOpenHTMLModalRef.current}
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
            <span
              data-privacy="otp"
              className="font-mono text-base font-bold tracking-widest text-emerald-950 dark:text-emerald-100 select-all tabular-nums"
            >
              {msg.otp_code}
            </span>
          </div>
          <div className="flex items-stretch border-t border-emerald-200/80 dark:border-emerald-800/60">
            <button
              type="button"
              onClick={() => onCopyTextWithKeyRef.current(msg.otp_code, msg.id)}
              className={`flex-1 min-w-0 py-1.5 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer tabular-nums ${
                isCopiedOTP
                  ? 'bg-emerald-600 text-white'
                  : 'bg-emerald-500/12 hover:bg-emerald-500/20 text-emerald-800 dark:text-emerald-200'
              }`}
            >
              {isCopiedOTP ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span data-privacy="otp">
                {isCopiedOTP
                  ? tr(`已复制 ${msg.otp_code}`, `Copied ${msg.otp_code}`)
                  : tr(`复制验证码 ${msg.otp_code}`, `Copy OTP ${msg.otp_code}`)}
              </span>
            </button>
            {IS_LITE_EDITION && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  triggerDiagnoseOTP();
                }}
                title={tr('诊断提码规则', 'Diagnose OTP extraction')}
                className="shrink-0 px-2.5 py-1.5 text-[10.5px] font-medium flex items-center gap-1 border-l border-emerald-200/80 dark:border-emerald-800/60 text-emerald-700/85 hover:bg-emerald-500/15 dark:text-emerald-300/90 transition-colors cursor-pointer"
              >
                <KeyRound className="w-3 h-3" />
                <span>{tr('提码诊断', 'Diagnose')}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {smartActionLink && !hideInlineOTPActions && (
        <>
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
              onClick={() => onCopyTextWithKeyRef.current(smartActionLink.url, `verify:${msg.id}`)}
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
          {IS_LITE_EDITION && !msg.otp_code && (
            <div className="mt-1 flex justify-end">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  triggerDiagnoseOTP();
                }}
                title={tr('诊断提码规则', 'Diagnose OTP extraction')}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] text-slate-400 hover:text-emerald-600 dark:text-tg-subtle dark:hover:text-emerald-300 cursor-pointer"
              >
                <KeyRound className="w-2.5 h-2.5" />
                <span>{tr('提码诊断', 'Diagnose')}</span>
              </button>
            </div>
          )}
        </>
      )}

      {!hideAttachments && msg.attachments.length > 0 && (
        <MessageAttachmentTray
          messageId={msg.id}
          attachments={msg.attachments}
          variant="card-inline"
          className={hasPrecedingBody ? 'mt-3' : 'mt-1.5'}
          onContentResize={onContentResizeRef.current}
          onPreviewAttachment={onPreviewAttachmentRef.current}
        />
      )}
    </>
  );
};

function isCopiedRelevantToMessage(
  copiedId: string | number | null,
  messageId: number
): boolean {
  return (
    copiedId === messageId ||
    copiedId === `verify:${messageId}` ||
    copiedId === `subaddr:${messageId}`
  );
}

function areBodyStatesEqual(
  prev: ResolvedMessageBodyState,
  next: ResolvedMessageBodyState
): boolean {
  return (
    prev.effectiveBodyMode === next.effectiveBodyMode &&
    prev.isOriginalMode === next.isOriginalMode &&
    prev.activeRichHTML === next.activeRichHTML &&
    prev.showNativeRich === next.showNativeRich &&
    prev.rawBody === next.rawBody &&
    prev.isLongText === next.isLongText &&
    prev.isServerTruncated === next.isServerTruncated &&
    prev.displayedText === next.displayedText &&
    prev.hasRichExtras === next.hasRichExtras &&
    (prev.smartActionLink?.url ?? null) === (next.smartActionLink?.url ?? null) &&
    (prev.smartActionLink?.label ?? null) === (next.smartActionLink?.label ?? null) &&
    Boolean(prev.smartActionLink?.isVerify) === Boolean(next.smartActionLink?.isVerify)
  );
}

export function areTelegramMessageBodyPropsEqual(
  prev: TelegramMessageBodyProps,
  next: TelegramMessageBodyProps
): boolean {
  return (
    prev.variant === next.variant &&
    prev.isOutbound === next.isOutbound &&
    prev.msg === next.msg &&
    areBodyStatesEqual(prev.bodyState, next.bodyState) &&
    prev.expanded === next.expanded &&
    prev.hasCachedFullHTML === next.hasCachedFullHTML &&
    prev.loadingFullContent === next.loadingFullContent &&
    prev.resolvedTheme === next.resolvedTheme &&
    prev.allowRemoteImages === next.allowRemoteImages &&
    prev.accountProxyMode === next.accountProxyMode &&
    prev.bubbleMaxHeight === next.bubbleMaxHeight &&
    prev.collapseLongBubbles === next.collapseLongBubbles &&
    prev.transErr === next.transErr &&
    prev.hideAttachments === next.hideAttachments &&
    prev.hideInlineOTPActions === next.hideInlineOTPActions &&
    prev.prioritizeImages === next.prioritizeImages &&
    prev.highlightTerms === next.highlightTerms &&
    isCopiedRelevantToMessage(prev.copiedId, prev.msg.id) ===
      isCopiedRelevantToMessage(next.copiedId, next.msg.id)
  );
}

export const TelegramMessageBody = React.memo(
  TelegramMessageBodyInner,
  areTelegramMessageBodyPropsEqual
);
