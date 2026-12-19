import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Film,
  FolderDown,
  Image as ImageIcon,
  Loader2,
  X,
} from 'lucide-react';
import { api, formatBytes, type Attachment } from '../api/client';
import { useModalPresence, useRetainedValue } from '../hooks/useAnimeMotion';
import { useI18n } from '../i18n';
import {
  downloadAttachmentsBatch,
  handleAttachmentLinkClick,
} from '../platform/bridge';
import { buildBatchArchiveFilename } from '../utils/attachmentSelection';
import {
  ImageLightboxStage,
  type LightboxImageMeta,
} from './ImageLightboxStage';
import {
  getAttachmentPreviewKind,
  partitionMessageAttachments,
  resolvePreviewGallery,
  shouldInlineDisplayAttachment,
  shouldInlineMediaAttachment,
  shouldInlineVideoAttachment,
  stepPreviewGalleryIndex,
  type AttachmentPreviewKind,
} from '../utils/attachmentPreview';

export {
  getAttachmentPreviewKind,
  partitionMessageAttachments,
  shouldInlineDisplayAttachment,
  shouldInlineMediaAttachment,
  shouldInlineVideoAttachment,
  type AttachmentPreviewKind,
};

export interface PreviewAttachmentTarget {
  messageId: number;
  attachment: Attachment;
  attachments?: Attachment[];
}

interface AttachmentPreviewModalProps {
  target: PreviewAttachmentTarget | null;
  onClose: () => void;
}

export const AttachmentPreviewModal: React.FC<AttachmentPreviewModalProps> = ({
  target,
  onClose,
}) => {
  const { tr } = useI18n();
  const retainedTarget = useRetainedValue(target);
  const effectiveTarget = target ?? retainedTarget;
  const isOpen = Boolean(
    target && getAttachmentPreviewKind(target.attachment)
  );
  const { mounted, backdropRef, panelRef } = useModalPresence(isOpen, {
    variant: 'lightbox',
  });

  const [mediaLoading, setMediaLoading] = useState(true);
  const [mediaError, setMediaError] = useState(false);
  const [imageMeta, setImageMeta] = useState<LightboxImageMeta | null>(null);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const gallery = useMemo(() => {
    if (!effectiveTarget) return { items: [] as Attachment[], activeIndex: 0 };
    return resolvePreviewGallery(
      effectiveTarget.attachments,
      effectiveTarget.attachment
    );
  }, [effectiveTarget]);

  const [activeIndex, setActiveIndex] = useState(gallery.activeIndex);

  useEffect(() => {
    if (!target) return;
    setActiveIndex(gallery.activeIndex);
  }, [target, target?.messageId, target?.attachment.id, gallery.activeIndex]);

  const att = gallery.items[activeIndex] ?? effectiveTarget?.attachment ?? null;
  const msgId = effectiveTarget?.messageId ?? 0;
  const kind = att ? getAttachmentPreviewKind(att) : null;
  const hasGalleryNav = gallery.items.length > 1;
  const imageOrder = useMemo(() => {
    if (!att || kind !== 'image') return 0;
    let order = 0;
    for (const item of gallery.items) {
      if (getAttachmentPreviewKind(item) === 'image') {
        order += 1;
        if (item.id === att.id) return order;
      }
    }
    return 1;
  }, [att, kind, gallery.items]);

  const videoOrder = useMemo(() => {
    if (!att || kind !== 'video') return 0;
    let order = 0;
    for (const item of gallery.items) {
      if (getAttachmentPreviewKind(item) === 'video') {
        order += 1;
        if (item.id === att.id) return order;
      }
    }
    return 1;
  }, [att, kind, gallery.items]);

  const stepGallery = (delta: -1 | 1) => {
    if (!hasGalleryNav) return;
    setActiveIndex((prev) => stepPreviewGalleryIndex(prev, gallery.items.length, delta));
  };

  useEffect(() => {
    setMediaLoading(true);
    setMediaError(false);
    setImageMeta(null);
  }, [msgId, att?.id]);

  // 退出预览瞬间立即暂停播放，卸载或切项时释放媒体管线，避免后台残音
  useEffect(() => {
    if (!isOpen && videoRef.current) {
      try {
        videoRef.current.pause();
      } catch {
        // ignore
      }
    }
  }, [isOpen]);

  useEffect(() => {
    const el = videoRef.current;
    return () => {
      if (!el) return;
      try {
        el.pause();
        el.removeAttribute('src');
        el.load();
      } catch {
        // ignore cleanup errors in restricted WebViews
      }
    };
  }, [msgId, att?.id, kind]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        onClose();
        return;
      }
      if (!hasGalleryNav) return;
      const activeTag = (document.activeElement?.tagName || '').toUpperCase();
      if (
        activeTag === 'INPUT' ||
        activeTag === 'TEXTAREA' ||
        activeTag === 'SELECT' ||
        activeTag === 'VIDEO'
      ) {
        return;
      }
      if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        ev.stopPropagation();
        setActiveIndex((prev) => stepPreviewGalleryIndex(prev, gallery.items.length, -1));
      } else if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        ev.stopPropagation();
        setActiveIndex((prev) => stepPreviewGalleryIndex(prev, gallery.items.length, 1));
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [target, onClose, hasGalleryNav, gallery.items.length]);

  // 仅单视频预览时自动聚焦播放器；多附件画廊下保持外层键盘 ←/→ 翻页畅通
  useEffect(() => {
    if (!hasGalleryNav && kind === 'video' && !mediaError && videoRef.current) {
      videoRef.current.focus();
    }
  }, [hasGalleryNav, kind, mediaError, msgId, att?.id]);

  const allDownloadItems = useMemo(() => {
    const source =
      effectiveTarget?.attachments && effectiveTarget.attachments.length > 0
        ? effectiveTarget.attachments
        : gallery.items;
    return source.filter((item) => !item.is_inline);
  }, [effectiveTarget?.attachments, gallery.items]);

  const handleDownloadAllGallery = async () => {
    if (downloadingAll || !msgId || allDownloadItems.length < 2) return;
    setDownloadingAll(true);
    try {
      await downloadAttachmentsBatch(
        allDownloadItems.map((item) => ({
          message_id: msgId,
          attachment_id: item.id,
          filename: item.filename,
        })),
        {
          archiveName: buildBatchArchiveFilename(
            allDownloadItems.length,
            `maillite-msg-${msgId}`
          ),
        }
      );
    } finally {
      setDownloadingAll(false);
    }
  };

  if (!mounted || !effectiveTarget || !att || !kind) return null;

  const inlineUrl = api.getAttachmentUrl(msgId, att.id, true);
  const downloadUrl = api.getAttachmentUrl(msgId, att.id, false);
  const sizeLabel =
    att.size > 0 ? formatBytes(att.size) : tr('未知大小', 'Unknown size');

  const kindLabel =
    kind === 'pdf'
      ? 'PDF'
      : kind === 'video'
      ? tr('视频预览', 'Video Preview')
      : tr('图片预览', 'Image Preview');

  const resolutionLabel =
    kind === 'image' && imageMeta
      ? `${imageMeta.naturalWidth} × ${imageMeta.naturalHeight}`
      : '';

  const modalContent = (
    <div
      ref={backdropRef}
      data-mh-modal-open={isOpen ? '1' : undefined}
      role="dialog"
      aria-modal={isOpen ? 'true' : undefined}
      aria-label={att.filename}
      onClick={onClose}
      className="fixed inset-0 z-[80] bg-black/82 backdrop-blur-md flex flex-col select-none desktop-no-drag"
    >
      {/* 顶部极简控制栏 */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="h-14 px-4 sm:px-6 flex items-center justify-between gap-3 border-b border-white/10 bg-tg-canvas-deep/80 text-white shrink-0 desktop-modal-topbar desktop-no-drag"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
            {kind === 'pdf' ? (
              <FileText className="w-4 h-4 text-rose-300" />
            ) : kind === 'video' ? (
              <Film className="w-4 h-4 text-sky-300" />
            ) : (
              <ImageIcon className="w-4 h-4 text-sky-300" />
            )}
          </div>
          <div className="min-w-0">
            <div
              data-privacy="content"
              className="text-xs sm:text-sm font-semibold text-white truncate"
            >
              {att.filename}
            </div>
            <div className="text-[11px] text-white/60 tabular-nums">
              {kind === 'image' && imageOrder > 0
                ? `${tr(`图${imageOrder}`, `Img ${imageOrder}`)} · `
                : kind === 'video' && videoOrder > 0
                ? `${tr(`视频${videoOrder}`, `Video ${videoOrder}`)} · `
                : ''}
              {hasGalleryNav ? `${activeIndex + 1} / ${gallery.items.length} · ` : ''}
              {resolutionLabel ? `${resolutionLabel} · ` : ''}
              {kindLabel} · {sizeLabel}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {kind === 'pdf' && (
            <a
              href={inlineUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={tr('在新标签页打开', 'Open in new tab')}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/18 text-white text-xs font-medium transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{tr('新窗口打开', 'Open Tab')}</span>
            </a>
          )}

          {allDownloadItems.length > 1 && (
            <button
              type="button"
              disabled={downloadingAll}
              onClick={() => void handleDownloadAllGallery()}
              title={tr(
                `一键下载全部 ${allDownloadItems.length} 个附件`,
                `Download all ${allDownloadItems.length} attachments`
              )}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/18 disabled:opacity-55 text-white text-xs font-medium transition-colors cursor-pointer disabled:cursor-wait"
            >
              {downloadingAll ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <FolderDown className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="hidden sm:inline">
                {downloadingAll
                  ? tr('打包中...', 'Saving...')
                  : tr(
                      `全部下载 (${allDownloadItems.length})`,
                      `Download All (${allDownloadItems.length})`
                    )}
              </span>
            </button>
          )}

          <a
            href={downloadUrl}
            download={att.filename}
            onClick={(e) => handleAttachmentLinkClick(e, msgId, att.id, att.filename)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/14 hover:bg-white/22 text-white text-xs font-medium transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{tr('下载原文件', 'Download')}</span>
          </a>

          <button
            type="button"
            onClick={onClose}
            title={tr('关闭预览 (Esc)', 'Close preview (Esc)')}
            aria-label={tr('关闭预览', 'Close preview')}
            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white/80 hover:text-white cursor-pointer mh-pressable"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 预览画布主体 */}
      <div
        ref={panelRef}
        data-privacy="media"
        className={`relative flex-1 min-h-0 flex items-center justify-center overflow-hidden ${
          kind === 'image' ? '' : 'p-3 sm:p-6'
        }`}
      >
        {hasGalleryNav && (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                stepGallery(-1);
              }}
              title={tr('上一项 (←)', 'Previous (←)')}
              aria-label={tr('上一项', 'Previous')}
              className="absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/50 hover:bg-black/72 border border-white/15 text-white/85 hover:text-white flex items-center justify-center backdrop-blur-xs transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                stepGallery(1);
              }}
              title={tr('下一项 (→)', 'Next (→)')}
              aria-label={tr('下一项', 'Next')}
              className="absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/50 hover:bg-black/72 border border-white/15 text-white/85 hover:text-white flex items-center justify-center backdrop-blur-xs transition-colors cursor-pointer"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </>
        )}
        {kind === 'image' ? (
          <ImageLightboxStage
            src={inlineUrl}
            alt={att.filename}
            resetKey={`${msgId}-${att.id}`}
            hasGalleryNav={hasGalleryNav}
            onBackdropClick={onClose}
            onImageMeta={setImageMeta}
            renderError={() => (
              <div className="px-6 py-5 rounded-2xl bg-tg-panel/95 border border-white/12 text-center space-y-3">
                <p className="text-xs text-white/75">
                  {tr('该图片无法直接内联渲染', 'Unable to preview this image inline')}
                </p>
                <a
                  href={downloadUrl}
                  download={att.filename}
                  onClick={(e) => handleAttachmentLinkClick(e, msgId, att.id, att.filename)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{tr('直接下载文件', 'Download File')}</span>
                </a>
              </div>
            )}
          />
        ) : kind === 'video' ? (
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-full max-h-full flex items-center justify-center"
          >
            {mediaLoading && !mediaError && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
                <Loader2 className="w-6 h-6 text-white/75 animate-spin" />
              </div>
            )}
            {mediaError ? (
              <div className="px-6 py-5 rounded-2xl bg-tg-panel/95 border border-white/12 text-center space-y-3 max-w-sm">
                <p className="text-xs text-white/80 leading-relaxed">
                  {tr(
                    '当前浏览器暂不支持直接播放此视频编码，请下载后使用系统播放器打开',
                    'This video codec cannot be played inline here. Please download and open it with your system player.'
                  )}
                </p>
                <a
                  href={downloadUrl}
                  download={att.filename}
                  onClick={(e) => handleAttachmentLinkClick(e, msgId, att.id, att.filename)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{tr('直接下载文件', 'Download File')}</span>
                </a>
              </div>
            ) : (
              <video
                ref={videoRef}
                key={`${msgId}-${att.id}`}
                src={inlineUrl}
                controls
                autoPlay
                playsInline
                preload="metadata"
                onLoadedData={() => setMediaLoading(false)}
                onCanPlay={() => setMediaLoading(false)}
                onError={() => {
                  setMediaLoading(false);
                  setMediaError(true);
                }}
                className="max-w-[92vw] max-h-[82vh] min-w-[260px] min-h-[160px] rounded-xl bg-black shadow-2xl outline-none"
              />
            )}
          </div>
        ) : (
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-5xl h-full max-h-[84vh] flex flex-col"
          >
            <iframe
              src={inlineUrl}
              title={att.filename}
              className="w-full h-full rounded-xl bg-white shadow-2xl border border-white/15"
            />
          </div>
        )}
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
};
