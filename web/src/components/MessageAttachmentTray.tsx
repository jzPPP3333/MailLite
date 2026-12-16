import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Image as ImageIcon } from 'lucide-react';
import { api, type Attachment } from '../api/client';
import { useI18n } from '../i18n';
import { useMailDisplayPrefs } from '../mailPrefs';
import { handleAttachmentLinkClick } from '../platform/bridge';
import {
  computeAttachmentThumbMetrics,
  filterVisibleMessageAttachments,
  getAttachmentPreviewKind,
  partitionMessageAttachments,
  resolveAttachmentChipMeta,
  resolveAttachmentTraySizing,
} from '../utils/attachmentPreview';
import { formatTGBytes } from '../tg/tgUtils';
import { AttachmentFileIcon } from './AttachmentFileIcon';
import { VideoThumbnailPreview } from './VideoThumbnailPreview';

export type MessageAttachmentTrayVariant = 'bubble-tray' | 'card-inline' | 'detail';

export interface MessageAttachmentTrayProps {
  messageId: number;
  attachments: readonly Attachment[];
  variant: MessageAttachmentTrayVariant;
  /** 仅 bubble-tray 用于控制与收发气泡一致的左右对齐方向 */
  align?: 'start' | 'end';
  /** 与相邻模块的额外容器间距样式 */
  className?: string;
  /** 纯附件消息无文字气泡时，由托盘承接搜索跳转或右键菜单的高亮边框 */
  standaloneFocusClass?: string;
  onContentResize?: () => void;
  onPreviewAttachment?: (att: Attachment) => void;
  onContextMenu?: (e: React.MouseEvent<HTMLElement>) => void;
  onPointerDown?: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerMove?: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerUp?: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerCancel?: (e: React.PointerEvent<HTMLElement>) => void;
}

/**
 * zcode 风格统一消息媒体与附件托盘：
 * - 图片与视频呈现为温润大圆角净白/深灰精致画框卡片，独立浮于正文气泡下方或整洁排布于详情头部；
 * - PDF 与普通文件采用单行全圆角药丸芯片（左侧语义彩色图标 + 截断文件名 + 右侧克制下载图标），与图片卡片视觉统一；
 * - 保留「图1/图2」「视频1/视频2」极简磨砂角标，方便对照正文引用与灯箱连续切换。
 */
export const MessageAttachmentTray: React.FC<MessageAttachmentTrayProps> = ({
  messageId,
  attachments,
  variant,
  align = 'start',
  className = '',
  standaloneFocusClass = '',
  onContentResize,
  onPreviewAttachment,
  onContextMenu,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}) => {
  const { tr } = useI18n();
  const { attachmentThumbHeight } = useMailDisplayPrefs();
  const [failedMediaIds, setFailedMediaIds] = useState<Record<number, boolean>>({});
  const [loadedImageIds, setLoadedImageIds] = useState<Record<number, boolean>>({});
  const onContentResizeRef = useRef(onContentResize);
  onContentResizeRef.current = onContentResize;

  const thumbMetrics = useMemo(
    () => computeAttachmentThumbMetrics(attachmentThumbHeight, variant),
    [attachmentThumbHeight, variant]
  );
  const traySizing = useMemo(
    () => resolveAttachmentTraySizing(thumbMetrics, variant),
    [thumbMetrics, variant]
  );

  const prevThumbHeightRef = useRef(thumbMetrics.height);
  useEffect(() => {
    if (prevThumbHeightRef.current === thumbMetrics.height) return;
    prevThumbHeightRef.current = thumbMetrics.height;
    const rafId = window.requestAnimationFrame(() => {
      onContentResizeRef.current?.();
    });
    const timerId = window.setTimeout(() => {
      onContentResizeRef.current?.();
    }, 170);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [thumbMetrics.height]);

  useEffect(() => {
    setFailedMediaIds({});
    setLoadedImageIds({});
  }, [messageId]);

  const visibleAttachments = useMemo(
    () => filterVisibleMessageAttachments(attachments),
    [attachments]
  );

  const { inlineMedia, fileAttachments } = useMemo(
    () => partitionMessageAttachments(visibleAttachments, failedMediaIds),
    [visibleAttachments, failedMediaIds]
  );

  if (inlineMedia.length === 0 && fileAttachments.length === 0) {
    return null;
  }

  const isDetail = variant === 'detail';
  const isBubbleTray = variant === 'bubble-tray';
  const isAlignEnd = isBubbleTray && align === 'end';

  const rowAlignCls = isAlignEnd ? 'justify-end' : 'justify-start';
  const colAlignCls = isAlignEnd ? 'items-end' : 'items-start';
  const containerWidthCls = traySizing.fillWidth ? 'w-full min-w-0' : '';
  const { compactOverlay } = thumbMetrics;

  // 统一 zcode 净白/深灰精致浮卡材质（亮色白底细描边微影，暗色柔和浮层底；零位移，悬停仅边框轻提亮）
  const mediaCardSurfaceCls =
    'bg-white dark:bg-[#2a2a2d] border border-black/[0.085] dark:border-white/[0.12] shadow-[0_1px_3px_rgba(15,23,42,0.06),0_4px_12px_rgba(15,23,42,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.34)] hover:border-black/[0.20] dark:hover:border-white/[0.26] transition-colors duration-150';

  // 对齐 zcode 单行全圆角文件药丸，并与图片画框保持同源净白/深灰细描边质感（在收件灰气泡下方亦保持清晰层次）
  const filePillSurfaceCls = isBubbleTray
    ? 'bg-white hover:bg-[#f7f7f9] dark:bg-[#2a2a2e] dark:hover:bg-[#333338] border border-black/[0.09] hover:border-black/[0.16] dark:border-white/[0.11] dark:hover:border-white/[0.19] shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:shadow-[0_1px_4px_rgba(0,0,0,0.24)] transition-colors duration-150'
    : 'bg-white/92 hover:bg-white dark:bg-[#2a2a2d] dark:hover:bg-[#323236] border border-black/[0.08] hover:border-black/[0.15] dark:border-white/[0.11] dark:hover:border-white/[0.19] shadow-2xs transition-colors duration-150';

  let imageCounter = 0;
  let videoCounter = 0;

  return (
    <div
      data-allhub-attachment-placement={
        isBubbleTray ? 'zcode-below-bubble' : variant
      }
      onContextMenu={onContextMenu}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      className={`flex flex-col ${colAlignCls} gap-1.5 ${containerWidthCls} max-w-full ${
        standaloneFocusClass
          ? `rounded-[16px] p-1 -m-1 transition-all duration-300${standaloneFocusClass}`
          : ''
      } ${className}`}
    >
      {inlineMedia.length > 0 && (
        <div
          data-allhub-inline-images-layout="zcode-tray"
          data-allhub-thumb-height={thumbMetrics.height}
          style={
            isDetail
              ? { maxHeight: `${thumbMetrics.detailListMaxHeight}px` }
              : undefined
          }
          className={`flex flex-wrap items-start ${rowAlignCls} gap-2 ${containerWidthCls} max-w-full ${
            isDetail ? 'overflow-y-auto attachment-tray-scroll py-0.5 pr-1' : ''
          }`}
        >
          {inlineMedia.map((att) => {
            const isVideo = getAttachmentPreviewKind(att) === 'video';
            const order = isVideo ? ++videoCounter : ++imageCounter;
            const inlineUrl = api.getAttachmentUrl(messageId, att.id, true);
            const downloadUrl = api.getAttachmentUrl(messageId, att.id, false);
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
                style={
                  isVideo
                    ? {
                        height: `${thumbMetrics.height}px`,
                        width: traySizing.videoWidthCss,
                        borderRadius: `${thumbMetrics.borderRadius}px`,
                      }
                    : {
                        height: `${thumbMetrics.height}px`,
                        minWidth: traySizing.imageMinWidthCss,
                        maxWidth: traySizing.imageMaxWidthCss,
                        width: isLoaded
                          ? undefined
                          : traySizing.imageSkeletonWidthCss,
                        borderRadius: `${thumbMetrics.borderRadius}px`,
                      }
                }
                className={`${
                  isVideo ? 'group/attvid' : 'group/attimg'
                } relative shrink-0 max-w-full overflow-hidden ${mediaCardSurfaceCls} ${
                  isVideo ? 'bg-slate-900/95 dark:bg-black/80' : ''
                }`}
              >
                <a
                  href={canPreview ? inlineUrl : downloadUrl}
                  download={canPreview ? undefined : att.filename}
                  data-privacy="media"
                  onClick={(e) => {
                    if (canPreview && onPreviewAttachment) {
                      e.preventDefault();
                      onPreviewAttachment(att);
                      return;
                    }
                    handleAttachmentLinkClick(e, messageId, att.id, att.filename);
                  }}
                  title={
                    canPreview
                      ? isVideo
                        ? `${fullBadgeText} · ${att.filename} (${sizeLabel}) · ${tr(
                            '点击播放视频',
                            'Click to play video'
                          )}`
                        : `${fullBadgeText} · ${att.filename} (${sizeLabel}) · ${tr(
                            '点击查看大图',
                            'Click to view full image'
                          )}`
                      : `${fullBadgeText} · ${att.filename} (${sizeLabel}) · ${tr(
                          '点击下载附件',
                          'Click to download'
                        )}`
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
                      variant={thumbMetrics.videoThumbVariant}
                      fillContainer
                      onReady={onContentResize}
                      onError={() => {
                        setFailedMediaIds((prev) =>
                          prev[att.id] ? prev : { ...prev, [att.id]: true }
                        );
                        onContentResize?.();
                      }}
                    />
                  ) : (
                    <>
                      {!isLoaded && (
                        <div className="absolute inset-0 flex items-center justify-center bg-slate-100/80 dark:bg-white/[0.05] animate-pulse pointer-events-none">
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
                            queueMicrotask(() => onContentResize?.());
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
                          onContentResize?.();
                        }}
                        onError={() => {
                          setFailedMediaIds((prev) =>
                            prev[att.id] ? prev : { ...prev, [att.id]: true }
                          );
                          onContentResize?.();
                        }}
                        style={{
                          minWidth: '100%',
                          maxWidth: traySizing.imageMaxWidthCss,
                        }}
                        className={`block h-full w-auto max-w-full object-cover transition-[opacity,filter] duration-150 group-hover/attimg:brightness-[1.04] ${
                          isLoaded ? 'opacity-100' : 'opacity-0'
                        }`}
                      />
                    </>
                  )}

                  {/* 左下角极简毛玻璃微编号角标（不压画面，方便对照正文「如图1/图2」） */}
                  <span
                    className={`pointer-events-none absolute bg-slate-950/58 dark:bg-black/70 text-white/95 font-medium leading-none tracking-tight tabular-nums backdrop-blur-[4px] ${
                      compactOverlay
                        ? 'bottom-0.5 left-0.5 px-1 py-[1.5px] rounded-[5px] text-[9px]'
                        : 'bottom-1 left-1 px-1.5 py-[2px] rounded-[6px] text-[9.5px]'
                    }`}
                  >
                    {badgeText}
                  </span>
                </a>

                <a
                  href={downloadUrl}
                  download={att.filename}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleAttachmentLinkClick(e, messageId, att.id, att.filename);
                  }}
                  title={tr('下载原文件', 'Download original file')}
                  aria-label={tr('下载原文件', 'Download original file')}
                  className={`absolute bg-slate-950/60 hover:bg-slate-950/82 border border-white/15 text-white backdrop-blur-xs flex items-center justify-center opacity-0 pointer-events-none ${
                    compactOverlay
                      ? 'top-1 right-1 w-5 h-5 rounded-[6px]'
                      : 'top-1.5 right-1.5 w-6 h-6 rounded-[8px]'
                  } ${
                    isVideo
                      ? 'group-hover/attvid:opacity-100 group-hover/attvid:pointer-events-auto'
                      : 'group-hover/attimg:opacity-100 group-hover/attimg:pointer-events-auto'
                  } focus-visible:opacity-100 focus-visible:pointer-events-auto transition-opacity`}
                >
                  <Download className={compactOverlay ? 'w-3 h-3' : 'w-3.5 h-3.5'} />
                </a>
              </div>
            );
          })}
        </div>
      )}

      {fileAttachments.length > 0 && (
        <div
          data-allhub-file-attachments-layout="zcode-pills"
          className={`flex flex-wrap items-center ${rowAlignCls} gap-1.5 ${containerWidthCls} max-w-full`}
        >
          {fileAttachments.map((att) => {
            const chipMeta = resolveAttachmentChipMeta(att.filename, att.content_type);
            const previewKind = getAttachmentPreviewKind(att);
            const downloadUrl = api.getAttachmentUrl(messageId, att.id, false);
            const canPreview = Boolean(previewKind && onPreviewAttachment);
            const sizeText =
              att.size > 0 ? formatTGBytes(att.size) : tr('未知大小', 'Unknown size');
            const actionHint = canPreview
              ? previewKind === 'video'
                ? tr('点击播放视频', 'Click to play video')
                : tr('点击预览附件', 'Click to preview')
              : tr('点击下载附件', 'Click to download');

            return (
              <div
                key={att.id}
                data-allhub-attachment-pill="1"
                className={`group/attfile inline-flex items-center h-[30px] rounded-full ${filePillSurfaceCls} max-w-full overflow-hidden`}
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
                    handleAttachmentLinkClick(e, messageId, att.id, att.filename);
                  }}
                  title={`${att.filename} · ${chipMeta.extLabel} · ${sizeText} · ${actionHint}`}
                  className="inline-flex items-center gap-1.5 pl-2.5 pr-1 h-full min-w-0 cursor-pointer"
                >
                  <AttachmentFileIcon
                    filename={att.filename}
                    contentType={att.content_type}
                    className="w-3.5 h-3.5"
                  />
                  <span
                    data-privacy="content"
                    className="text-[12px] font-medium text-[#1d1d1f] dark:text-tg-text truncate max-w-[164px] sm:max-w-[192px] leading-none"
                  >
                    {att.filename}
                  </span>
                </a>

                <a
                  href={downloadUrl}
                  download={att.filename}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleAttachmentLinkClick(e, messageId, att.id, att.filename);
                  }}
                  title={`${tr('下载原文件', 'Download original file')} (${sizeText})`}
                  aria-label={`${tr('下载原文件', 'Download original file')} ${att.filename}`}
                  className="mr-1 w-[22px] h-[22px] rounded-full flex items-center justify-center text-[#86868b] hover:text-tg-accent-ink hover:bg-black/[0.06] dark:text-tg-muted dark:hover:text-tg-accent-soft dark:hover:bg-white/[0.10] shrink-0 transition-colors"
                >
                  <Download className="w-3 h-3" />
                </a>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
