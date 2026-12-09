import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  ExternalLink,
  FileText,
  Film,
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
  shouldInlineDisplayAttachment,
  shouldInlineMediaAttachment,
  shouldInlineVideoAttachment,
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
  const [mediaLoading, setMediaLoading] = useState(true);
  const [mediaError, setMediaError] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const att = target?.attachment ?? null;
  const msgId = target?.messageId ?? 0;
  const kind = att ? getAttachmentPreviewKind(att) : null;

  useEffect(() => {
    setMediaLoading(true);
    setMediaError(false);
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
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [target, onClose]);

  useEffect(() => {
    if (kind === 'video' && !mediaError && videoRef.current) {
      videoRef.current.focus();
    }
  }, [kind, mediaError, msgId, att?.id]);

  if (!target || !att || !kind) return null;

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
            ) : kind === 'video' ? (
              <Film className="w-4 h-4 text-sky-300" />
            ) : (
              <ImageIcon className="w-4 h-4 text-sky-300" />
            )}
          </div>
          <div className="min-w-0">
            <div className="text-xs sm:text-sm font-semibold text-white truncate">
              {att.filename}
            </div>
            <div className="text-[11px] text-white/60 tabular-nums">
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
      <div className="flex-1 min-h-0 p-3 sm:p-6 flex items-center justify-center overflow-hidden">
        {kind === 'image' ? (
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-full max-h-full flex items-center justify-center"
          >
            {mediaLoading && !mediaError && (
              <div className="absolute inset-0 flex items-center justify-center">
                <Loader2 className="w-6 h-6 text-white/70 animate-spin" />
              </div>
            )}
            {mediaError ? (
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
                onLoad={() => setMediaLoading(false)}
                onError={() => {
                  setMediaLoading(false);
                  setMediaError(true);
                }}
                className={`max-w-[92vw] max-h-[82vh] object-contain rounded-lg shadow-2xl transition-opacity duration-150 ${
                  mediaLoading ? 'opacity-0' : 'opacity-100'
                }`}
              />
            )}
          </div>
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
};
