import React, { useEffect, useState } from 'react';
import { Download, ExternalLink, FileText, Image as ImageIcon, Loader2, X } from 'lucide-react';
import { api, formatBytes, type Attachment } from '../api/client';
import { useI18n } from '../i18n';
import { handleAttachmentLinkClick } from '../platform/bridge';

export type AttachmentPreviewKind = 'image' | 'pdf';

export interface PreviewAttachmentTarget {
  messageId: number;
  attachment: Attachment;
}

export function getAttachmentPreviewKind(
  att: Pick<Attachment, 'filename' | 'content_type'>
): AttachmentPreviewKind | null {
  const ct = (att.content_type || '').trim().toLowerCase();
  const fn = (att.filename || '').trim().toLowerCase();

  if (
    ct === 'application/pdf' ||
    ct.includes('/pdf') ||
    fn.endsWith('.pdf')
  ) {
    return 'pdf';
  }

  if (
    /^image\/(png|jpe?g|gif|webp|bmp|avif|svg\+xml)$/i.test(ct) ||
    /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(fn)
  ) {
    return 'image';
  }

  return null;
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

  const att = target?.attachment ?? null;
  const msgId = target?.messageId ?? 0;
  const kind = att ? getAttachmentPreviewKind(att) : null;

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
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [target, onClose]);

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
      className="fixed inset-0 z-[70] bg-slate-950/82 backdrop-blur-md flex flex-col select-none"
    >
      {/* 顶部极简控制栏 */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="h-14 px-4 sm:px-6 flex items-center justify-between gap-3 border-b border-white/10 bg-slate-950/50 text-white shrink-0 desktop-modal-topbar desktop-drag-region"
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
      <div className="flex-1 min-h-0 p-3 sm:p-6 flex items-center justify-center overflow-hidden">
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
              <div className="px-6 py-5 rounded-2xl bg-slate-900/90 border border-white/12 text-center space-y-3">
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
