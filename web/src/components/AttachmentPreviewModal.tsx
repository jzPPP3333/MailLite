import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Loader2,
  X,
} from 'lucide-react';
import { api, formatBytes, type Attachment } from '../api/client';
import { useI18n } from '../i18n';
import { handleAttachmentLinkClick } from '../platform/bridge';
import {
  getAttachmentPreviewKind,
  partitionMessageAttachments,
  resolvePreviewGallery,
  shouldInlineDisplayAttachment,
  stepPreviewGalleryIndex,
  type AttachmentPreviewKind,
} from '../utils/attachmentPreview';

export {
  getAttachmentPreviewKind,
  partitionMessageAttachments,
  shouldInlineDisplayAttachment,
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
  const [imgLoading, setImgLoading] = useState(true);
  const [imgError, setImgError] = useState(false);

  const gallery = useMemo(() => {
    if (!target) return { items: [] as Attachment[], activeIndex: 0 };
    return resolvePreviewGallery(target.attachments, target.attachment);
  }, [target]);

  const [activeIndex, setActiveIndex] = useState(gallery.activeIndex);

  useEffect(() => {
    setActiveIndex(gallery.activeIndex);
  }, [target?.messageId, target?.attachment.id, gallery.activeIndex]);

  const att = gallery.items[activeIndex] ?? target?.attachment ?? null;
  const msgId = target?.messageId ?? 0;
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

  const stepGallery = (delta: -1 | 1) => {
    if (!hasGalleryNav) return;
    setActiveIndex((prev) => stepPreviewGalleryIndex(prev, gallery.items.length, delta));
  };

  useEffect(() => {
    setImgLoading(true);
    setImgError(false);
  }, [msgId, att?.id]);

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
      if (hasGalleryNav && ev.key === 'ArrowLeft') {
        ev.preventDefault();
        ev.stopPropagation();
        setActiveIndex((prev) => stepPreviewGalleryIndex(prev, gallery.items.length, -1));
      } else if (hasGalleryNav && ev.key === 'ArrowRight') {
        ev.preventDefault();
        ev.stopPropagation();
        setActiveIndex((prev) => stepPreviewGalleryIndex(prev, gallery.items.length, 1));
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [target, onClose, hasGalleryNav, gallery.items.length]);

  if (!target || !att || !kind) return null;

  const inlineUrl = api.getAttachmentUrl(msgId, att.id, true);
  const downloadUrl = api.getAttachmentUrl(msgId, att.id, false);
  const sizeLabel =
    att.size > 0 ? formatBytes(att.size) : tr('未知大小', 'Unknown size');

  return (
    <div
      data-mh-modal-open="1"
      role="dialog"
      aria-modal="true"
      aria-label={att.filename}
      onClick={onClose}
      className="fixed inset-0 z-[70] bg-black/82 backdrop-blur-md flex flex-col select-none desktop-no-drag"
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
            ) : (
              <ImageIcon className="w-4 h-4 text-sky-300" />
            )}
          </div>
          <div className="min-w-0">
            <div className="text-xs sm:text-sm font-semibold text-white truncate">
              {att.filename}
            </div>
            <div className="text-[11px] text-white/60 tabular-nums">
              {kind === 'image' && imageOrder > 0
                ? `${tr(`图${imageOrder}`, `Img ${imageOrder}`)} · `
                : ''}
              {hasGalleryNav ? `${activeIndex + 1} / ${gallery.items.length} · ` : ''}
              {kind === 'pdf' ? 'PDF' : tr('图片预览', 'Image Preview')} · {sizeLabel}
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
            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white/80 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 预览画布主体 */}
      <div className="relative flex-1 min-h-0 p-3 sm:p-6 flex items-center justify-center overflow-hidden">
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
              className="absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-black/50 hover:bg-black/72 border border-white/15 text-white/85 hover:text-white flex items-center justify-center backdrop-blur-xs transition-colors cursor-pointer"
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
              className="absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-black/50 hover:bg-black/72 border border-white/15 text-white/85 hover:text-white flex items-center justify-center backdrop-blur-xs transition-colors cursor-pointer"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </>
        )}
        {kind === 'image' ? (
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-full max-h-full flex items-center justify-center"
          >
            {imgLoading && !imgError && (
              <div className="absolute inset-0 flex items-center justify-center">
                <Loader2 className="w-6 h-6 text-white/70 animate-spin" />
              </div>
            )}
            {imgError ? (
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
            ) : (
              <img
                src={inlineUrl}
                alt={att.filename}
                onLoad={() => setImgLoading(false)}
                onError={() => {
                  setImgLoading(false);
                  setImgError(true);
                }}
                className={`max-w-[92vw] max-h-[82vh] object-contain rounded-lg shadow-2xl transition-opacity duration-150 ${
                  imgLoading ? 'opacity-0' : 'opacity-100'
                }`}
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
};
