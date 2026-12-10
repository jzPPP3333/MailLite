import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { VideoThumbnailPreview } from '../../components/VideoThumbnailPreview';
import { useI18n } from '../../i18n';
import type { CompactAccountLike } from '../../utils/accountCompactLabel';
import {
  buildBubbleReplyQuoteDisplay,
  type ResolvedReplyQuoteTarget,
} from '../../utils/tgReplyQuote';

interface TelegramBubbleReplyQuoteProps {
  target: ResolvedReplyQuoteTarget;
  variant: 'bubble-out' | 'bubble-in' | 'card';
  showAccountTag?: boolean;
  accounts?: readonly CompactAccountLike[];
  onJumpToMessage: (targetId: number) => void;
}

/**
 * 方案 A：Telegram 原生气泡内嵌引用条。
 * 与发信前 `TelegramReplyDock` 引用条同源（左侧 2.5px 竖线 + 原发件人 + 单行摘要 + 可选 30px 媒体缩略图），
 * 左键点击直接平滑滚动定位并高亮原邮件（不在当前页时自动跨页拉取）。
 */
export const TelegramBubbleReplyQuote: React.FC<
  TelegramBubbleReplyQuoteProps
> = ({ target, variant, showAccountTag = false, accounts, onJumpToMessage }) => {
  const { tr } = useI18n();
  const [failedMediaIds, setFailedMediaIds] = useState<Record<number, boolean>>(
    {}
  );

  useEffect(() => {
    setFailedMediaIds({});
  }, [target.id]);

  const quote = useMemo(
    () =>
      buildBubbleReplyQuoteDisplay(target, {
        showAccountTag,
        accounts,
        failedMediaIds,
        tr,
      }),
    [target, showAccountTag, accounts, failedMediaIds, tr]
  );

  const containerStyle =
    variant === 'bubble-out'
      ? 'mb-2 bg-[#1273de]/[0.10] hover:bg-[#1273de]/[0.16] border-[#1273de]/[0.14] dark:bg-white/[0.085] dark:hover:bg-white/[0.13] dark:border-white/[0.09]'
      : variant === 'card'
      ? 'mt-2.5 mb-1 bg-black/[0.038] hover:bg-black/[0.068] border-black/[0.06] dark:bg-white/[0.055] dark:hover:bg-white/[0.095] dark:border-white/[0.08]'
      : 'mb-2 bg-black/[0.045] hover:bg-black/[0.078] border-black/[0.06] dark:bg-white/[0.06] dark:hover:bg-white/[0.10] dark:border-white/[0.08]';

  const barStyle =
    variant === 'bubble-out'
      ? 'bg-[#1273de] dark:bg-[#6cb6ff]'
      : 'bg-tg-accent dark:bg-tg-accent-soft';

  const senderStyle =
    variant === 'bubble-out'
      ? 'text-[#0e5bb3] dark:text-[#84c5ff]'
      : 'text-tg-accent-ink dark:text-[#6cb6ff]';

  const summaryStyle =
    variant === 'bubble-out'
      ? 'text-[#14263b]/76 dark:text-[#f2f2f7]/78'
      : 'text-[#55555a] dark:text-[#b5b5bc]';

  return (
    <button
      type="button"
      data-bubble-reply-quote={quote.targetId}
      onClick={(e) => {
        e.stopPropagation();
        onJumpToMessage(quote.targetId);
      }}
      title={tr(
        `回复 ${quote.senderLabel}：${quote.summaryText}（点击定位到原邮件）`,
        `Replying to ${quote.senderLabel}: ${quote.summaryText} (Click to jump)`
      )}
      aria-label={tr(
        `定位到回复的原邮件：${quote.senderLabel}，${quote.summaryText}`,
        `Jump to replied email from ${quote.senderLabel}: ${quote.summaryText}`
      )}
      className={`group/rquote w-full max-w-full text-left px-2 py-1.5 rounded-[9px] border flex items-center gap-2 min-w-0 transition-colors cursor-pointer select-none ${containerStyle}`}
    >
      <span
        aria-hidden="true"
        className={`w-[2.5px] self-stretch min-h-[26px] rounded-full shrink-0 ${barStyle}`}
      />
      <div className="flex-1 min-w-0">
        <div
          data-privacy="identity"
          className={`text-[11px] font-semibold leading-tight truncate ${senderStyle}`}
        >
          {quote.senderLabel}
        </div>
        <div
          data-privacy="content"
          className={`text-[11.5px] leading-snug truncate mt-0.5 ${summaryStyle}`}
        >
          {quote.summaryText}
        </div>
      </div>

      {quote.firstMedia && (
        <span
          data-privacy="media"
          className="relative shrink-0 h-[30px] min-w-[30px] max-w-[48px] rounded-[6px] overflow-hidden border border-black/[0.10] dark:border-white/[0.16] bg-black/[0.06] dark:bg-black/25 flex items-center justify-center"
        >
          {quote.isFirstMediaVideo ? (
            <VideoThumbnailPreview
              src={api.getAttachmentUrl(quote.targetId, quote.firstMedia.id, true)}
              variant="quote"
              onError={() =>
                setFailedMediaIds((prev) =>
                  prev[quote.firstMedia!.id]
                    ? prev
                    : { ...prev, [quote.firstMedia!.id]: true }
                )
              }
            />
          ) : (
            <img
              src={api.getAttachmentUrl(quote.targetId, quote.firstMedia.id, true)}
              alt={quote.firstMedia.filename}
              loading="lazy"
              decoding="async"
              onError={() =>
                setFailedMediaIds((prev) =>
                  prev[quote.firstMedia!.id]
                    ? prev
                    : { ...prev, [quote.firstMedia!.id]: true }
                )
              }
              className="block w-full h-full object-cover"
            />
          )}
          {quote.extraMediaCount > 0 && (
            <span className="pointer-events-none absolute bottom-0 right-0 px-1 py-[1px] rounded-tl-[4px] bg-black/75 text-white text-[9px] font-semibold leading-none tabular-nums">
              +{quote.extraMediaCount}
            </span>
          )}
        </span>
      )}
    </button>
  );
};
